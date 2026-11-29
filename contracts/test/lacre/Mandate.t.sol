// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LacreTestBase} from "./LacreTestBase.sol";
import {LacreTypes} from "../../src/lacre/LacreTypes.sol";

contract MandateTest is LacreTestBase {
    uint256 constant DAY = 1 days;

    function _agentInvoice(string memory salt, uint96 amount) internal returns (bytes32) {
        return _create(keccak256(bytes(salt)), agent, amount);
    }

    // ---------- two-step binding ----------

    function test_acceptOwner_bindsAgentAndEmits() public {
        vm.expectEmit(true, true, false, false, address(lacre));
        emit LacreTypes.AgentOwnerAccepted(agent, owner);
        vm.prank(agent);
        lacre.acceptOwner(owner);

        assertEq(lacre.agentOf(agent).owner, owner);
    }

    function test_acceptOwner_revertsOnZeroOrSelf() public {
        vm.startPrank(agent);
        vm.expectRevert(LacreTypes.InvalidOwner.selector);
        lacre.acceptOwner(address(0));
        vm.expectRevert(LacreTypes.InvalidOwner.selector);
        lacre.acceptOwner(agent);
        vm.stopPrank();
    }

    function test_acceptOwner_isOneTime() public {
        vm.startPrank(agent);
        lacre.acceptOwner(owner);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.OwnerAlreadyAccepted.selector, agent));
        lacre.acceptOwner(stranger);
        vm.stopPrank();
    }

    function test_setMandate_revertsWithoutAcceptance() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotAgentOwner.selector, agent, owner));
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, uint64(block.timestamp + MANDATE_LIFETIME));
    }

    function test_setMandate_revertsForAnyoneButTheAcceptedOwner() public {
        vm.prank(agent);
        lacre.acceptOwner(owner);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotAgentOwner.selector, agent, stranger));
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, uint64(block.timestamp + MANDATE_LIFETIME));
    }

    function test_strangerCannotBlockSomeoneElsesAddress() public {
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotAgentOwner.selector, payer, stranger));
        lacre.setMandate(payer, 1, 1, uint64(block.timestamp + 1));
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotAgentOwner.selector, payer, stranger));
        lacre.revokeMandate(payer);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotAgentOwner.selector, payer, stranger));
        lacre.setMerchantAllowed(payer, merchant, false);
        vm.stopPrank();

        bytes32 id = _create(keccak256("ordinary"), payer, PRICE);
        _pay(payer, payerKey, id);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    function test_agentWithOwnerButNoMandateCannotPay() public {
        vm.prank(agent);
        lacre.acceptOwner(owner);
        bytes32 id = _agentInvoice("no-mandate", PRICE);
        _payExpectRevert(agent, agentKey, id, abi.encodeWithSelector(LacreTypes.NoMandate.selector, agent));
    }

    // ---------- payments within and outside the mandate ----------

    function test_agent_paysWithinMandateAndRecordsSpend() public {
        _bindAgent();
        bytes32 id = _agentInvoice("ok", PRICE);
        _pay(agent, agentKey, id);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(lacre.spentToday(agent), PRICE);
    }

    function test_agent_revertsWhenMerchantNotAllowed() public {
        _bindAgent();
        vm.prank(owner);
        lacre.setMerchantAllowed(agent, merchant, false);
        bytes32 id = _agentInvoice("disallowed", PRICE);
        _payExpectRevert(
            agent,
            agentKey,
            id,
            abi.encodeWithSelector(LacreTypes.MerchantNotAllowed.selector, agent, merchant)
        );
    }

    function test_agent_revertsOverPerInvoiceCap() public {
        _bindAgent();
        bytes32 id = _agentInvoice("too-big", PER_INVOICE_CAP + 1);
        _payExpectRevert(
            agent,
            agentKey,
            id,
            abi.encodeWithSelector(LacreTypes.OverInvoiceCap.selector, PER_INVOICE_CAP + 1, PER_INVOICE_CAP)
        );
    }

    function test_agent_revertsWhenDailyCapUsedUp() public {
        _bindAgent();
        _pay(agent, agentKey, _agentInvoice("a", PER_INVOICE_CAP));
        bytes32 second = _agentInvoice("b", PRICE + 1);
        uint256 spentAfter = PER_INVOICE_CAP + PRICE + 1;
        _payExpectRevert(
            agent,
            agentKey,
            second,
            abi.encodeWithSelector(LacreTypes.OverDailyCap.selector, spentAfter, DAILY_CAP)
        );
    }

    function test_spentToday_isZeroOnANewUtcDayBeforeAnyPayment() public {
        _bindAgent();
        _pay(agent, agentKey, _agentInvoice("yesterday", PRICE));
        assertEq(lacre.spentToday(agent), PRICE);

        vm.warp((block.timestamp / DAY + 1) * DAY); // 00:00 UTC the next day
        assertEq(lacre.spentToday(agent), 0);
    }

    /// @dev Fixed UTC day: spending resets at 00:00 UTC, not 24 hours after the first payment.
    function test_dailyCap_resetsAtUtcMidnightNotAfterRolling24Hours() public {
        vm.warp(10 * DAY + DAY - 60); // 23:59 UTC
        _bindAgent();
        _pay(agent, agentKey, _agentInvoice("late", PER_INVOICE_CAP));
        vm.warp(11 * DAY + 60); // 00:01 UTC next day, only 2 minutes later
        _pay(agent, agentKey, _agentInvoice("early", PER_INVOICE_CAP));

        assertEq(lacre.spentToday(agent), PER_INVOICE_CAP);
        assertEq(token.balanceOf(merchant), 2 * PER_INVOICE_CAP);
    }

    function test_setMerchantAllowed_updatesAllowListAndEmits() public {
        _bindAgent();
        assertTrue(lacre.isMerchantAllowed(agent, merchant));
        vm.expectEmit(true, true, false, true, address(lacre));
        emit LacreTypes.MerchantAllowed(agent, merchant, false);
        vm.prank(owner);
        lacre.setMerchantAllowed(agent, merchant, false);
        assertFalse(lacre.isMerchantAllowed(agent, merchant));
    }

    function test_setMerchantAllowed_revertsOnZeroMerchant() public {
        _bindAgent();
        vm.prank(owner);
        vm.expectRevert(LacreTypes.ZeroAddress.selector);
        lacre.setMerchantAllowed(agent, address(0), true);
    }

    function test_setMandate_revertsOnInvalidValues() public {
        vm.prank(agent);
        lacre.acceptOwner(owner);
        uint64 future = uint64(block.timestamp + MANDATE_LIFETIME);
        vm.startPrank(owner);
        vm.expectRevert(LacreTypes.InvalidMandate.selector);
        lacre.setMandate(agent, 0, DAILY_CAP, future);
        vm.expectRevert(LacreTypes.InvalidMandate.selector);
        lacre.setMandate(agent, DAILY_CAP + 1, DAILY_CAP, future);
        vm.expectRevert(LacreTypes.InvalidMandate.selector);
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, uint64(block.timestamp));
        vm.stopPrank();
    }

    // ---------- revocation: immediate and permanent ----------

    function test_revokeBeforeAnyMandate_isAllowedAndPermanent() public {
        vm.prank(agent);
        lacre.acceptOwner(owner);
        vm.prank(owner);
        lacre.revokeMandate(agent);

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, uint64(block.timestamp + MANDATE_LIFETIME));
        bytes32 id = _agentInvoice("revoked-early", PRICE);
        _payExpectRevert(agent, agentKey, id, abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
    }

    function test_renewal_keepsTodaysSpending() public {
        _bindAgent();
        _pay(agent, agentKey, _agentInvoice("before-renewal", PER_INVOICE_CAP));
        _setMandate(uint64(block.timestamp) + 2 * MANDATE_LIFETIME);

        assertEq(lacre.spentToday(agent), PER_INVOICE_CAP);
        bytes32 id = _agentInvoice("after-renewal", PRICE + 1);
        uint256 spentAfter = PER_INVOICE_CAP + PRICE + 1;
        _payExpectRevert(
            agent,
            agentKey,
            id,
            abi.encodeWithSelector(LacreTypes.OverDailyCap.selector, spentAfter, DAILY_CAP)
        );
    }

    function test_revokedMandate_blocksPaymentImmediately() public {
        _bindAgent();
        bytes32 id = _agentInvoice("revoked", PRICE);
        vm.expectEmit(true, false, false, false, address(lacre));
        emit LacreTypes.MandateRevoked(agent);
        vm.prank(owner);
        lacre.revokeMandate(agent);

        _payExpectRevert(agent, agentKey, id, abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
    }

    /// @dev Revoking must never turn the agent back into an ordinary payer.
    function test_revokedAgentNeverFallsBackToOrdinaryPayer() public {
        _bindAgent();
        vm.prank(owner);
        lacre.revokeMandate(agent);
        vm.roll(block.number + 1000);
        vm.warp(block.timestamp + 365 days);

        bytes32 id = _agentInvoice("much-later", 1);
        _payExpectRevert(agent, agentKey, id, abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_revocationIsPermanent_ownerCannotSetNewMandate() public {
        _bindAgent();
        vm.startPrank(owner);
        lacre.revokeMandate(agent);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, uint64(block.timestamp + MANDATE_LIFETIME));
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
        lacre.setMerchantAllowed(agent, merchant, true);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
        lacre.revokeMandate(agent);
        vm.stopPrank();
    }

    // ---------- expiry: blocks while expired, renewable by the same owner ----------

    function test_expiredMandate_blocksPayment() public {
        _bindAgent();
        bytes32 id = _agentInvoice("expired", PRICE);
        uint64 expiresAt = lacre.mandateOf(agent).expiresAt;
        vm.warp(expiresAt);

        _payExpectRevert(
            agent, agentKey, id, abi.encodeWithSelector(LacreTypes.MandateExpired.selector, agent, expiresAt)
        );
    }

    function test_expiredMandate_canBeRenewedBySameOwner() public {
        _bindAgent();
        bytes32 id = _agentInvoice("renewed", PRICE);
        vm.warp(lacre.mandateOf(agent).expiresAt + 1);
        _setMandate(uint64(block.timestamp) + MANDATE_LIFETIME);

        _pay(agent, agentKey, id);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    function test_expiredMandate_cannotBeRenewedByStranger() public {
        _bindAgent();
        vm.warp(lacre.mandateOf(agent).expiresAt + 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotAgentOwner.selector, agent, stranger));
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, uint64(block.timestamp + MANDATE_LIFETIME));
    }

    function testFuzz_agent_neverPaysAboveCaps(uint96 amount) public {
        _bindAgent();
        amount = uint96(bound(amount, 1, 100e6));
        bytes32 id = _agentInvoice("fuzz", amount);
        if (amount > PER_INVOICE_CAP) {
            _payExpectRevert(
                agent,
                agentKey,
                id,
                abi.encodeWithSelector(LacreTypes.OverInvoiceCap.selector, amount, PER_INVOICE_CAP)
            );
            return;
        }
        _pay(agent, agentKey, id);
        assertLe(lacre.spentToday(agent), DAILY_CAP);
    }
}
