// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IReceiveWithAuthorization} from "./IReceiveWithAuthorization.sol";
import {LacreKeyRegistry} from "./LacreKeyRegistry.sol";
import {LacreMandates} from "./LacreMandates.sol";
import {KeyKind, InvoiceStatus} from "./LacreTypes.sol";

/// @title Lacre
/// @notice Post-quantum encrypted and signed invoices, paid in tUSD8 with EIP-3009.
/// @dev - The invoice is encrypted off-chain to the payer's registered X-Wing key and signed with the
///        merchant's registered ML-DSA-65 key. Both go only in `InvoiceCreated`; the signature is
///        verified off-chain with the pqc-sdk core library (decision 5). No `pq_` prefix anywhere.
///      - Payment is `receiveWithAuthorization` only, submitted by the payer (decision 3). There is no
///        approve + pay path and no relayer. Tokens pass through this contract and go to the merchant
///        in the same transaction; the contract's balance is zero after every call. tUSD8 sent to
///        this contract directly (outside Lacre) cannot be recovered: there is no admin or sweep.
contract Lacre is LacreKeyRegistry, LacreMandates, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice The longest an EIP-3009 authorization may stay valid.
    uint256 public constant MAX_AUTHORIZATION_WINDOW = 1 hours;

    /// @notice Size limits (decision 1), the same values as lacre-crypto, measured with @pqc-sdk/core 0.12.0.
    ///         ML-DSA-65 signatures are always 3,309 bytes. X-Wing adds 1,150 bytes to the padded
    ///         plaintext: 1 block = 2,174 bytes, 16 blocks (lacre-crypto's maximum) = 17,534 bytes.
    uint256 public constant SIGNATURE_BYTES = 3309;
    uint256 public constant MIN_CIPHERTEXT_BYTES = 2174;
    uint256 public constant MAX_CIPHERTEXT_BYTES = 17534;

    IERC20 public immutable token;

    mapping(bytes32 id => Invoice) private _invoices;

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Invoice id: `keccak256(merchant, salt)`, with a random 32-byte salt from the merchant's
    ///         client. Known before signing, unguessable, and no one else can claim it first.
    function invoiceId(address merchant, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(merchant, salt));
    }

    /// @notice The EIP-3009 nonce the payer must sign. Binds the authorization to this contract and invoice.
    function authorizationNonce(bytes32 id) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), id));
    }

    /// @notice Publish an invoice. The caller must own a non-revoked ML-DSA-65 key, and `payer` a
    ///         non-revoked X-Wing key. `amount` is in 6-decimal tUSD8 units.
    function createInvoice(
        bytes32 salt,
        address payer,
        uint96 amount,
        bytes calldata ciphertext,
        bytes calldata signature
    ) external returns (bytes32 id) {
        if (payer == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (ciphertext.length < MIN_CIPHERTEXT_BYTES || ciphertext.length > MAX_CIPHERTEXT_BYTES) {
            revert InvalidCiphertextLength(ciphertext.length, MIN_CIPHERTEXT_BYTES, MAX_CIPHERTEXT_BYTES);
        }
        if (signature.length != SIGNATURE_BYTES) {
            revert InvalidSignatureLength(signature.length, SIGNATURE_BYTES);
        }
        uint24 signingKeyVersion = _requireActiveKey(msg.sender, KeyKind.Signing);
        uint24 payerKeyVersion = _requireActiveKey(payer, KeyKind.Encryption);

        id = invoiceId(msg.sender, salt);
        if (_invoices[id].status != InvoiceStatus.None) revert InvoiceExists(id);

        bytes32 ciphertextHash = keccak256(ciphertext);
        _invoices[id] = Invoice({
            merchant: msg.sender,
            // casting to 'uint64' is safe because block numbers stay far below 2^64
            // forge-lint: disable-next-line(unsafe-typecast)
            createdBlock: uint64(block.number),
            status: InvoiceStatus.Open,
            signingKeyVersion: signingKeyVersion,
            payer: payer,
            amount: amount,
            ciphertextHash: ciphertextHash
        });
        emit InvoiceCreated(
            id,
            msg.sender,
            payer,
            amount,
            signingKeyVersion,
            payerKeyVersion,
            ciphertextHash,
            ciphertext,
            signature
        );
    }

    /// @notice Pay invoice `id` with an EIP-3009 `ReceiveWithAuthorization` signed by the payer, with
    ///         `to` = this contract, `value` = the stored amount and `nonce` = `authorizationNonce(id)`.
    /// @dev `from` is always `msg.sender`, which must be the invoice's payer: the payer submits their
    ///      own transaction. A signature for any other amount or nonce is rejected by the token.
    ///      Only `validBefore` is capped (now + 1 hour); `validAfter` is checked by the token, so the
    ///      usable window is never longer than 1 hour from this call.
    function payWithAuthorization(
        bytes32 id,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Invoice memory invoice = _invoices[id];
        _requireOpen(id, invoice.status);
        if (msg.sender != invoice.payer) revert NotPayer(msg.sender, invoice.payer);
        if (_isRevoked(invoice.merchant, KeyKind.Signing, invoice.signingKeyVersion)) {
            revert InvoiceKeyRevoked(id, invoice.signingKeyVersion);
        }
        uint256 maxValidBefore = block.timestamp + MAX_AUTHORIZATION_WINDOW;
        if (validBefore > maxValidBefore) revert AuthorizationTooLong(validBefore, maxValidBefore);
        _enforceMandate(invoice.payer, invoice.merchant, invoice.amount);

        _invoices[id].status = InvoiceStatus.Paid;
        emit InvoicePaid(id, invoice.payer, invoice.merchant, invoice.amount);

        // forge lint flags this call (reentrancy-no-eth) because the nonReentrant guard's own `_status`
        // is reset after it. Reviewed: the invoice is already Paid (CEI) and the function is nonReentrant.
        IReceiveWithAuthorization(address(token))
            .receiveWithAuthorization(
                invoice.payer,
                address(this),
                invoice.amount,
                validAfter,
                validBefore,
                authorizationNonce(id),
                v,
                r,
                s
            );
        token.safeTransfer(invoice.merchant, invoice.amount);
    }

    /// @notice Cancel an open invoice. Only its merchant can, and a cancelled invoice can never be paid.
    ///         The id stays taken, so the same salt can't be reused.
    function cancelInvoice(bytes32 id) external {
        Invoice memory invoice = _invoices[id];
        if (invoice.status == InvoiceStatus.None) revert UnknownInvoice(id);
        if (msg.sender != invoice.merchant) revert NotMerchant(msg.sender, invoice.merchant);
        _requireOpen(id, invoice.status);

        _invoices[id].status = InvoiceStatus.Cancelled;
        emit InvoiceCancelled(id, msg.sender);
    }

    function invoiceOf(bytes32 id) external view returns (Invoice memory) {
        return _invoices[id];
    }

    function _requireOpen(bytes32 id, InvoiceStatus status) private pure {
        if (status == InvoiceStatus.None) revert UnknownInvoice(id);
        if (status == InvoiceStatus.Paid) revert AlreadyPaid(id);
        if (status == InvoiceStatus.Cancelled) revert AlreadyCancelled(id);
    }
}
