// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LacreTestBase} from "./LacreTestBase.sol";
import {Lacre} from "../../src/lacre/Lacre.sol";
import {KeyKind, InvoiceStatus, LacreTypes} from "../../src/lacre/LacreTypes.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";

contract PaymentTest is LacreTestBase {
    bytes32 id;

    function test_constructor_revertsOnZeroToken() public {
        vm.expectRevert(LacreTypes.ZeroAddress.selector);
        new Lacre(IERC20(address(0)));
    }

    function setUp() public override {
        super.setUp();
        id = _create(keccak256("salt-1"), payer, PRICE);
    }

    function test_pay_movesFundsToMerchantAndLeavesNoBalance() public {
        vm.expectEmit(true, true, true, true, address(lacre));
        emit LacreTypes.InvoicePaid(id, payer, merchant, PRICE);
        _pay(payer, payerKey, id);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(payer), 100e6 - PRICE);
        assertEq(token.balanceOf(address(lacre)), 0);
        assertEq(uint8(lacre.invoiceOf(id).status), uint8(InvoiceStatus.Paid));
    }

    function test_pay_revertsForUnknownInvoice() public {
        bytes32 unknown = keccak256("never created");
        uint256 validBefore = block.timestamp + ONE_HOUR;
        (uint8 v, bytes32 r, bytes32 s) =
            _sign(payerKey, payer, lacre.authorizationNonce(unknown), PRICE, validBefore);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.UnknownInvoice.selector, unknown));
        lacre.payWithAuthorization(unknown, 0, validBefore, v, r, s);
    }

    function test_pay_revertsWhenAlreadyPaid() public {
        _pay(payer, payerKey, id);
        _payExpectRevert(payer, payerKey, id, abi.encodeWithSelector(LacreTypes.AlreadyPaid.selector, id));
    }

    function test_pay_revertsWhenSenderIsNotThePayer() public {
        (address other, uint256 otherKey) = makeAddrAndKey("other");
        token.mint(other, 100e6);
        _payExpectRevert(
            other, otherKey, id, abi.encodeWithSelector(LacreTypes.NotPayer.selector, other, payer)
        );
    }

    /// @dev decision 3: no relayer. Even a valid signature from the payer can't be submitted by someone else.
    function test_pay_revertsWhenRelayerSubmitsThePayersSignature() public {
        uint256 validBefore = block.timestamp + ONE_HOUR;
        (uint8 v, bytes32 r, bytes32 s) =
            _sign(payerKey, payer, lacre.authorizationNonce(id), PRICE, validBefore);
        address relayer = makeAddr("relayer");
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotPayer.selector, relayer, payer));
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    function test_pay_revertsWhenSignedAmountDiffersFromStoredAmount() public {
        uint256 validBefore = block.timestamp + ONE_HOUR;
        (uint8 v, bytes32 r, bytes32 s) =
            _sign(payerKey, payer, lacre.authorizationNonce(id), PRICE - 1, validBefore);
        vm.prank(payer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    function test_pay_revertsWhenAuthorizationLastsMoreThanOneHour() public {
        uint256 validBefore = block.timestamp + ONE_HOUR + 1;
        (uint8 v, bytes32 r, bytes32 s) =
            _sign(payerKey, payer, lacre.authorizationNonce(id), PRICE, validBefore);
        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(
                LacreTypes.AuthorizationTooLong.selector, validBefore, block.timestamp + ONE_HOUR
            )
        );
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    function test_pay_acceptsAuthorizationOfExactlyOneHour() public {
        _pay(payer, payerKey, id);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    function test_pay_revertsWhenNonceIsNotBoundToThisInvoice() public {
        uint256 validBefore = block.timestamp + ONE_HOUR;
        bytes32 wrongNonce = keccak256("some other nonce");
        (uint8 v, bytes32 r, bytes32 s) = _sign(payerKey, payer, wrongNonce, PRICE, validBefore);
        vm.prank(payer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    function test_pay_authorizationForOneInvoiceCannotPayAnother() public {
        bytes32 other = _create(keccak256("salt-2"), payer, PRICE);
        uint256 validBefore = block.timestamp + ONE_HOUR;
        (uint8 v, bytes32 r, bytes32 s) =
            _sign(payerKey, payer, lacre.authorizationNonce(id), PRICE, validBefore);
        vm.prank(payer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        lacre.payWithAuthorization(other, 0, validBefore, v, r, s);
    }

    function test_authorizationNonce_isBoundToContractAndInvoice() public view {
        assertEq(lacre.authorizationNonce(id), keccak256(abi.encode(address(lacre), id)));
    }

    // ---------- signing key version at payment time (decision 5) ----------

    function test_pay_revertsAfterSigningVersionIsRevoked() public {
        vm.prank(merchant);
        lacre.revokeKey(KeyKind.Signing, 1);
        _payExpectRevert(
            payer, payerKey, id, abi.encodeWithSelector(LacreTypes.InvoiceKeyRevoked.selector, id, 1)
        );
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_pay_stillWorksAfterRotation() public {
        _publish(merchant, KeyKind.Signing, "merchant ml-dsa-65 public key v2");
        _pay(payer, payerKey, id);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    function test_pay_revokingOlderVersionBlocksOnlyItsInvoices() public {
        _publish(merchant, KeyKind.Signing, "merchant ml-dsa-65 public key v2");
        bytes32 signedWithV2 = _create(keccak256("salt-v2"), payer, PRICE);
        vm.prank(merchant);
        lacre.revokeKey(KeyKind.Signing, 1);

        _payExpectRevert(
            payer, payerKey, id, abi.encodeWithSelector(LacreTypes.InvoiceKeyRevoked.selector, id, 1)
        );
        _pay(payer, payerKey, signedWithV2);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    function test_pay_onlyTheKeyOwnerCanRevokeTheVersion() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NoKey.selector, stranger, KeyKind.Signing));
        lacre.revokeKey(KeyKind.Signing, 1);

        _pay(payer, payerKey, id);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    /// @dev decision 3: there is no approve + pay path, and no fallback that could accept one.
    function test_noApproveAndPayFunctionExists() public {
        vm.prank(payer);
        (bool ok,) = address(lacre).call(abi.encodeWithSignature("pay(bytes32,uint256)", id, PRICE));
        assertFalse(ok);
    }

    function testFuzz_pay_anyAmountGoesToMerchant(uint96 amount) public {
        amount = uint96(bound(amount, 1, 100e6));
        bytes32 fuzzId = _create(keccak256(abi.encode(amount)), payer, amount);
        _pay(payer, payerKey, fuzzId);

        assertEq(token.balanceOf(merchant), amount);
        assertEq(token.balanceOf(address(lacre)), 0);
    }
}
