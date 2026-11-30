// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What a registered key is for. The algorithm is fixed per kind:
///         Encryption = X-Wing (X25519 + ML-KEM-768), Signing = ML-DSA-65.
enum KeyKind {
    Encryption,
    Signing
}

/// @notice Invoice lifecycle: Open → Paid, or Open → Cancelled. `None` means the id was never created.
enum InvoiceStatus {
    None,
    Open,
    Paid,
    Cancelled
}

/// @title LacreTypes
/// @notice Shared structs, events and errors for Lacre's key registry, agent mandates and invoices.
interface LacreTypes {
    /// @dev Storage for one key version. The full key lives only in `KeyPublished`.
    ///      Each version can be revoked on its own; rotation revokes nothing.
    struct KeyVersion {
        bytes32 keyHash;
        uint64 blockNumber;
        bool revoked;
    }

    /// @dev Exactly 3 storage slots (decision 1).
    struct Invoice {
        // slot 1
        address merchant;
        uint64 createdBlock;
        InvoiceStatus status;
        uint24 signingKeyVersion;
        // slot 2
        address payer;
        uint96 amount;
        // slot 3
        bytes32 ciphertextHash;
    }

    /// @dev Who an agent address answers to. `owner == address(0)` means not an agent.
    struct AgentRecord {
        address owner;
        bool hasMandate;
        bool revoked;
    }

    struct Mandate {
        uint96 perInvoiceCap;
        uint96 dailyCap;
        uint64 expiresAt;
    }

    /// @dev Spending in one fixed UTC day (`block.timestamp / 1 days`).
    struct DailySpend {
        uint64 day;
        uint96 spent;
    }

    // ---------- key registry ----------
    event KeyPublished(
        address indexed account,
        KeyKind indexed kind,
        uint24 indexed version,
        bytes32 keyHash,
        bytes publicKey
    );
    event KeyRevoked(address indexed account, KeyKind indexed kind, uint24 indexed version);

    error EmptyKey();
    error KeyTooLong(uint256 length, uint256 max);
    error NoKey(address account, KeyKind kind);
    error UnknownKeyVersion(address account, KeyKind kind, uint24 version);
    error KeyAlreadyRevoked(address account, KeyKind kind);

    // ---------- agent mandates ----------
    event AgentOwnerAccepted(address indexed agent, address indexed owner);
    event MandateSet(address indexed agent, uint96 perInvoiceCap, uint96 dailyCap, uint64 expiresAt);
    event MerchantAllowed(address indexed agent, address indexed merchant, bool allowed);
    event MandateRevoked(address indexed agent);

    error InvalidOwner();
    error OwnerAlreadyAccepted(address agent);
    error NotAgentOwner(address agent, address caller);
    error AgentRevoked(address agent);
    error NoMandate(address agent);
    error MandateExpired(address agent, uint64 expiresAt);
    error InvalidMandate();
    error MerchantNotAllowed(address agent, address merchant);
    error OverInvoiceCap(uint256 amount, uint256 cap);
    error OverDailyCap(uint256 spentAfter, uint256 cap);

    // ---------- invoices and payment ----------
    event InvoiceCreated(
        bytes32 indexed id,
        address indexed merchant,
        address indexed payer,
        uint96 amount,
        uint24 signingKeyVersion,
        uint24 payerKeyVersion,
        bytes32 ciphertextHash,
        bytes ciphertext,
        bytes signature
    );
    event InvoicePaid(bytes32 indexed id, address indexed payer, address indexed merchant, uint96 amount);
    event InvoiceCancelled(bytes32 indexed id, address indexed merchant);

    error ZeroAddress();
    error ZeroAmount();
    error InvalidCiphertextLength(uint256 length, uint256 min, uint256 max);
    error InvalidSignatureLength(uint256 length, uint256 expected);
    error InvoiceExists(bytes32 id);
    error UnknownInvoice(bytes32 id);
    error AlreadyPaid(bytes32 id);
    error AlreadyCancelled(bytes32 id);
    error NotMerchant(address caller, address merchant);
    error NotPayer(address caller, address payer);
    error InvoiceKeyRevoked(bytes32 id, uint24 signingKeyVersion);
    error AuthorizationTooLong(uint256 validBefore, uint256 maxValidBefore);
}
