// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Lacre} from "../../src/lacre/Lacre.sol";
import {KeyKind, InvoiceStatus, LacreTypes} from "../../src/lacre/LacreTypes.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8Fork is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Lacre against the REAL tUSD8 on a local fork of Aevum testnet. `deal` writes balances
///         into the fork only; nothing is sent to the real network. Run with: make test-fork
contract LacreForkTest is Test {
    ITUSD8Fork constant TUSD8 = ITUSD8Fork(0x456569838f1d43009A91ebA4263147Afd7233483);
    uint96 constant AMOUNT = 10_000; // 0.01 tUSD8 (6 decimals), the size used on Aevum

    Lacre lacre;
    address merchant = makeAddr("merchant");
    address owner = makeAddr("owner");

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        lacre = new Lacre(IERC20(address(TUSD8)));
        vm.prank(merchant);
        lacre.publishKey(KeyKind.Signing, "merchant ml-dsa-65 key");
    }

    function _payerWithKey(string memory name) internal returns (address who, uint256 key) {
        (who, key) = makeAddrAndKey(name);
        deal(address(TUSD8), who, 1e6);
        vm.prank(who);
        lacre.publishKey(KeyKind.Encryption, "x-wing key");
    }

    function _invoice(address to, string memory salt) internal returns (bytes32) {
        vm.prank(merchant);
        return lacre.createInvoice(keccak256(bytes(salt)), to, AMOUNT, new bytes(2174), new bytes(3309));
    }

    function _authorize(address from, uint256 key, bytes32 id)
        internal
        view
        returns (uint256 validBefore, uint8 v, bytes32 r, bytes32 s)
    {
        validBefore = block.timestamp + 1 hours;
        Signing.Auth memory a =
            Signing.Auth(from, address(lacre), AMOUNT, 0, validBefore, lacre.authorizationNonce(id));
        (v, r, s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);
    }

    function test_realTusd8_customerPaysInvoice() public {
        (address payer, uint256 key) = _payerWithKey("payer");
        bytes32 id = _invoice(payer, "fork-invoice-1");
        (uint256 validBefore, uint8 v, bytes32 r, bytes32 s) = _authorize(payer, key, id);

        vm.prank(payer);
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), AMOUNT);
        assertEq(TUSD8.balanceOf(address(lacre)), 0);
        assertTrue(TUSD8.authorizationState(payer, lacre.authorizationNonce(id)));
        assertEq(uint8(lacre.invoiceOf(id).status), uint8(InvoiceStatus.Paid));
    }

    function test_realTusd8_relayerCannotSubmit() public {
        (address payer, uint256 key) = _payerWithKey("payer");
        bytes32 id = _invoice(payer, "fork-invoice-2");
        (uint256 validBefore, uint8 v, bytes32 r, bytes32 s) = _authorize(payer, key, id);
        address relayer = makeAddr("relayer");

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotPayer.selector, relayer, payer));
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    function test_realTusd8_agentPaysWithinMandateThenIsBlockedAfterRevocation() public {
        (address agent, uint256 key) = _payerWithKey("agent");
        vm.prank(agent);
        lacre.acceptOwner(owner);
        vm.startPrank(owner);
        lacre.setMandate(agent, AMOUNT, 2 * AMOUNT, uint64(block.timestamp + 1 days));
        lacre.setMerchantAllowed(agent, merchant, true);
        vm.stopPrank();

        bytes32 first = _invoice(agent, "fork-agent-1");
        (uint256 validBefore, uint8 v, bytes32 r, bytes32 s) = _authorize(agent, key, first);
        vm.prank(agent);
        lacre.payWithAuthorization(first, 0, validBefore, v, r, s);
        assertEq(TUSD8.balanceOf(merchant), AMOUNT);

        vm.prank(owner);
        lacre.revokeMandate(agent);
        bytes32 second = _invoice(agent, "fork-agent-2");
        (validBefore, v, r, s) = _authorize(agent, key, second);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AgentRevoked.selector, agent));
        lacre.payWithAuthorization(second, 0, validBefore, v, r, s);
        assertEq(TUSD8.balanceOf(merchant), AMOUNT);
    }
}
