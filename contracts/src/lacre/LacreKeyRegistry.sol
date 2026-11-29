// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {KeyKind, LacreTypes} from "./LacreTypes.sol";

/// @title LacreKeyRegistry
/// @notice Each account publishes its own post-quantum public keys (decision 2): an X-Wing key to
///         receive invoices and, for merchants, an ML-DSA-65 key to sign them.
/// @dev The full key goes only in `KeyPublished`. Storage keeps its hash, block and revoked flag per
///      version, so a client can fetch the event with one `eth_getLogs` call and check it against the hash.
///      - Publishing again rotates to a new active version. Rotation revokes nothing: older versions stay
///        valid for the invoices they signed.
///      - The owner can revoke any of their versions, including older ones (for example, when a leak is
///        found after rotating). Invoices signed with a revoked version can no longer be paid.
abstract contract LacreKeyRegistry is LacreTypes {
    /// @notice Upper bound on a published key, so a mistake can't emit an unbounded event.
    ///         Serialized keys measured at 1,642 (X-Wing) and 2,626 (ML-DSA-65) characters.
    uint256 public constant MAX_PUBLIC_KEY_BYTES = 4096;

    mapping(address account => mapping(KeyKind kind => uint24 version)) private _activeVersion;
    mapping(address account => mapping(KeyKind kind => mapping(uint24 version => KeyVersion))) private
        _versions;

    /// @notice Publish a new key of `kind` for the caller. Returns its version (1 for the first key).
    function publishKey(KeyKind kind, bytes calldata publicKey) external returns (uint24 version) {
        uint256 length = publicKey.length;
        if (length == 0) revert EmptyKey();
        if (length > MAX_PUBLIC_KEY_BYTES) revert KeyTooLong(length, MAX_PUBLIC_KEY_BYTES);

        version = _activeVersion[msg.sender][kind] + 1;
        bytes32 keyHash = keccak256(publicKey);
        // casting to 'uint64' is safe because block numbers stay far below 2^64
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 blockNumber = uint64(block.number);
        _activeVersion[msg.sender][kind] = version;
        _versions[msg.sender][kind][version] =
            KeyVersion({keyHash: keyHash, blockNumber: blockNumber, revoked: false});
        emit KeyPublished(msg.sender, kind, version, keyHash, publicKey);
    }

    /// @notice Revoke one of the caller's own versions of `kind`, active or older. Can't be undone;
    ///         publishing a new key creates a new, non-revoked version.
    function revokeKey(KeyKind kind, uint24 version) external {
        uint24 latest = _activeVersion[msg.sender][kind];
        if (latest == 0) revert NoKey(msg.sender, kind);
        if (version == 0 || version > latest) revert UnknownKeyVersion(msg.sender, kind, version);
        KeyVersion memory kv = _versions[msg.sender][kind][version];
        if (kv.revoked) revert KeyAlreadyRevoked(msg.sender, kind);

        _versions[msg.sender][kind][version] =
            KeyVersion({keyHash: kv.keyHash, blockNumber: kv.blockNumber, revoked: true});
        emit KeyRevoked(msg.sender, kind, version);
    }

    /// @notice The account's active (latest) version of `kind`, and whether it is revoked. 0 = none.
    function activeKey(address account, KeyKind kind) external view returns (uint24 version, bool revoked) {
        version = _activeVersion[account][kind];
        revoked = _versions[account][kind][version].revoked;
    }

    function keyVersion(address account, KeyKind kind, uint24 version)
        external
        view
        returns (KeyVersion memory)
    {
        return _versions[account][kind][version];
    }

    /// @dev Reverts unless `account`'s active version of `kind` exists and is not revoked; returns it.
    function _requireActiveKey(address account, KeyKind kind) internal view returns (uint24 version) {
        version = _activeVersion[account][kind];
        if (version == 0) revert NoKey(account, kind);
        if (_versions[account][kind][version].revoked) revert KeyAlreadyRevoked(account, kind);
    }

    function _isRevoked(address account, KeyKind kind, uint24 version) internal view returns (bool) {
        return _versions[account][kind][version].revoked;
    }
}
