// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Lacre} from "../../src/lacre/Lacre.sol";
import {KeyKind} from "../../src/lacre/LacreTypes.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";
import {Signing} from "../Signing.sol";

/// @dev Shared setup: a merchant with an ML-DSA-65 key, a customer and an agent with X-Wing keys,
///      and an owner who can give the agent a mandate. Keys are placeholder bytes: the contract
///      only hashes them; real keys are checked off-chain by the pqc-sdk core library.
abstract contract LacreTestBase is Test {
    MockUSD8 internal token;
    Lacre internal lacre;

    address internal merchant = makeAddr("merchant");
    address internal owner = makeAddr("owner");
    address internal stranger = makeAddr("stranger");
    address internal payer;
    uint256 internal payerKey;
    address internal agent;
    uint256 internal agentKey;

    uint96 internal constant PRICE = 5e6; // 5 tUSD8 (6 decimals)
    uint96 internal constant PER_INVOICE_CAP = 10e6;
    uint96 internal constant DAILY_CAP = 15e6;
    uint64 internal constant MANDATE_LIFETIME = 7 days;
    uint256 internal constant ONE_HOUR = 1 hours;

    bytes internal constant MERCHANT_SIGNING_KEY = "merchant ml-dsa-65 public key v1";
    bytes internal constant PAYER_ENCRYPTION_KEY = "payer x-wing public key v1";
    bytes internal constant AGENT_ENCRYPTION_KEY = "agent x-wing public key v1";
    /// Realistic sizes (decision 1): a 1-block X-Wing ciphertext and an ML-DSA-65 signature.
    uint256 internal constant ONE_BLOCK_CIPHERTEXT_BYTES = 2174;
    uint256 internal constant SIGNATURE_BYTES = 3309;
    bytes internal CIPHERTEXT;
    bytes internal SIGNATURE;

    /// @dev `length` bytes with a recognizable pattern, so different fixtures never hash the same.
    function _filled(uint256 length, uint8 seed) internal pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i = 0; i < length; i++) {
            out[i] = bytes1(uint8(i) ^ seed);
        }
    }

    function setUp() public virtual {
        CIPHERTEXT = _filled(ONE_BLOCK_CIPHERTEXT_BYTES, 0xc1);
        SIGNATURE = _filled(SIGNATURE_BYTES, 0x51);
        (payer, payerKey) = makeAddrAndKey("payer");
        (agent, agentKey) = makeAddrAndKey("agent");
        token = new MockUSD8();
        lacre = new Lacre(IERC20(address(token)));
        token.mint(payer, 100e6);
        token.mint(agent, 100e6);

        _publish(merchant, KeyKind.Signing, MERCHANT_SIGNING_KEY);
        _publish(payer, KeyKind.Encryption, PAYER_ENCRYPTION_KEY);
        _publish(agent, KeyKind.Encryption, AGENT_ENCRYPTION_KEY);
    }

    // ---------- helpers ----------

    function _publish(address account, KeyKind kind, bytes memory key) internal returns (uint24) {
        vm.prank(account);
        return lacre.publishKey(kind, key);
    }

    function _create(bytes32 salt, address to, uint96 amount) internal returns (bytes32) {
        vm.prank(merchant);
        return lacre.createInvoice(salt, to, amount, CIPHERTEXT, SIGNATURE);
    }

    function _sign(uint256 key, address from, bytes32 nonce, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: from,
            to: address(lacre),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: nonce
        });
        return Signing.signReceive(vm, key, token.DOMAIN_SEPARATOR(), a);
    }

    /// @dev `from` signs the correct authorization for `id` and submits it from its own wallet.
    function _pay(address from, uint256 key, bytes32 id) internal {
        uint256 validBefore = block.timestamp + ONE_HOUR;
        uint96 amount = lacre.invoiceOf(id).amount;
        (uint8 v, bytes32 r, bytes32 s) = _sign(key, from, lacre.authorizationNonce(id), amount, validBefore);
        vm.prank(from);
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    /// @dev Same as `_pay`, but expects the payment to revert with `err`.
    function _payExpectRevert(address from, uint256 key, bytes32 id, bytes memory err) internal {
        uint256 validBefore = block.timestamp + ONE_HOUR;
        uint96 amount = lacre.invoiceOf(id).amount;
        (uint8 v, bytes32 r, bytes32 s) = _sign(key, from, lacre.authorizationNonce(id), amount, validBefore);
        vm.prank(from);
        vm.expectRevert(err);
        lacre.payWithAuthorization(id, 0, validBefore, v, r, s);
    }

    /// @dev Agent accepts `owner`, who gives it a mandate allowing `merchant`.
    function _bindAgent() internal {
        vm.prank(agent);
        lacre.acceptOwner(owner);
        _setMandate(uint64(block.timestamp) + MANDATE_LIFETIME);
        vm.prank(owner);
        lacre.setMerchantAllowed(agent, merchant, true);
    }

    function _setMandate(uint64 expiresAt) internal {
        vm.prank(owner);
        lacre.setMandate(agent, PER_INVOICE_CAP, DAILY_CAP, expiresAt);
    }
}
