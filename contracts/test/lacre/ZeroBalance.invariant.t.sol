// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Lacre} from "../../src/lacre/Lacre.sol";
import {KeyKind, InvoiceStatus} from "../../src/lacre/LacreTypes.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";
import {Signing} from "../Signing.sol";

/// @dev Calls Lacre in random orders: create invoices, pay them as a customer or as an agent,
///      change and revoke the mandate. Reverts are allowed; only the invariants must hold.
contract LacreHandler is Test {
    Lacre internal lacre;
    MockUSD8 internal token;
    address public merchant;
    address internal owner;
    address internal payer;
    uint256 internal payerKey;
    address internal agent;
    uint256 internal agentKey;

    bytes32[] internal ids;
    uint256 public totalPaid;
    uint256 public paymentsMade;
    uint256 internal saltCounter;

    constructor(Lacre lacre_, MockUSD8 token_) {
        lacre = lacre_;
        token = token_;
        merchant = makeAddr("merchant");
        owner = makeAddr("owner");
        (payer, payerKey) = makeAddrAndKey("payer");
        (agent, agentKey) = makeAddrAndKey("agent");
        token.mint(payer, type(uint96).max);
        token.mint(agent, type(uint96).max);

        vm.prank(merchant);
        lacre.publishKey(KeyKind.Signing, "merchant key");
        vm.prank(payer);
        lacre.publishKey(KeyKind.Encryption, "payer key");
        vm.prank(agent);
        lacre.publishKey(KeyKind.Encryption, "agent key");
        vm.prank(agent);
        lacre.acceptOwner(owner);
        vm.startPrank(owner);
        lacre.setMandate(agent, 50e6, 100e6, uint64(block.timestamp + 30 days));
        lacre.setMerchantAllowed(agent, merchant, true);
        vm.stopPrank();
    }

    function createInvoice(uint96 amount, bool forAgent) external {
        amount = uint96(bound(amount, 1, 1_000e6));
        vm.prank(merchant);
        bytes32 id = lacre.createInvoice(
            keccak256(abi.encode(saltCounter++)),
            forAgent ? agent : payer,
            amount,
            new bytes(2174),
            new bytes(3309)
        );
        ids.push(id);
    }

    function pay(uint256 index) external {
        if (ids.length == 0) return;
        bytes32 id = _findPayable(index);
        address from = lacre.invoiceOf(id).payer;
        uint256 key = from == agent ? agentKey : payerKey;
        uint96 amount = lacre.invoiceOf(id).amount;
        uint256 validBefore = block.timestamp + 1 hours;
        Signing.Auth memory a =
            Signing.Auth(from, address(lacre), amount, 0, validBefore, lacre.authorizationNonce(id));
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, token.DOMAIN_SEPARATOR(), a);
        vm.prank(from);
        try lacre.payWithAuthorization(id, 0, validBefore, v, r, s) {
            totalPaid += amount;
            paymentsMade++;
        } catch {}
    }

    function warp(uint32 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 1, 2 days));
    }

    function revokeAgent() external {
        vm.prank(owner);
        try lacre.revokeMandate(agent) {} catch {}
    }

    /// @dev Starting at `index`, the first open invoice whose signing version isn't revoked. Falls back
    ///      to `ids[index]` (whose payment will revert) when none is left.
    function _findPayable(uint256 index) internal view returns (bytes32) {
        for (uint256 i = 0; i < ids.length; i++) {
            bytes32 candidate = ids[(index % ids.length + i) % ids.length];
            Lacre.Invoice memory inv = lacre.invoiceOf(candidate);
            bool open = inv.status == InvoiceStatus.Open;
            if (open && !lacre.keyVersion(merchant, KeyKind.Signing, inv.signingKeyVersion).revoked) {
                return candidate;
            }
        }
        return ids[index % ids.length];
    }

    function cancel(uint256 index) external {
        if (ids.length == 0) return;
        vm.prank(merchant);
        try lacre.cancelInvoice(ids[index % ids.length]) {} catch {}
    }

    /// @dev Rotates the merchant's signing key and revokes the previous version, which blocks the
    ///      open invoices it signed while new invoices keep working.
    function rotateAndRevokePrevious() external {
        vm.startPrank(merchant);
        uint24 version = lacre.publishKey(KeyKind.Signing, abi.encode("merchant key", saltCounter++));
        lacre.revokeKey(KeyKind.Signing, version - 1);
        vm.stopPrank();
    }
}

contract ZeroBalanceInvariantTest is Test {
    MockUSD8 internal token;
    Lacre internal lacre;
    LacreHandler internal handler;

    function setUp() public {
        token = new MockUSD8();
        lacre = new Lacre(IERC20(address(token)));
        handler = new LacreHandler(lacre, token);
        targetContract(address(handler));
    }

    /// @dev decision 3: tokens pass through the contract but it never keeps a balance.
    function invariant_contractBalanceIsAlwaysZero() public view {
        assertEq(token.balanceOf(address(lacre)), 0);
    }

    /// @dev Every successful payment reached the merchant in full.
    function invariant_merchantReceivedEverythingPaid() public view {
        assertEq(token.balanceOf(handler.merchant()), handler.totalPaid());
    }

    /// @dev Guards against a vacuous pass: every run must actually move tokens through Lacre.
    function afterInvariant() public view {
        assertGt(handler.paymentsMade(), 0, "no payment succeeded in this run");
    }
}
