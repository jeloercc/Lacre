// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {KeyKind, LacreTypes} from "./LacreTypes.sol";

/// @title LacreKeyRegistry
/// @notice Each account publishes its own post-quantum public keys (decision 2): an X-Wing key to
///         receive invoices and, for merchants, an ML-DSA-65 key to sign them.
/// @dev The full key goes only in `KeyPublished`. Storage keeps its hash and block per version, so a
///      client can fetch the event with one `eth_getLogs` call and check it against the hash.
///      Publishing again rotates to a new version; old versions stay readable for old invoices.
abstract contract LacreKeyRegistry is LacreTypes {
    /// @notice Upper bound on a published key, so a mistake can't emit an unbounded event.
    ///         Serialized keys measured at 1,642 (X-Wing) and 2,626 (ML-DSA-65) characters.
    uint256 public constant MAX_PUBLIC_KEY_BYTES = 4096;

    mapping(address account => mapping(KeyKind kind => ActiveKey)) private _active;
    mapping(address account => mapping(KeyKind kind => mapping(uint24 version => KeyVersion))) private
        _versions;

    /// @notice Publish a new key of `kind` for the caller. Returns its version (1 for the first key).
    function publishKey(KeyKind kind, bytes calldata publicKey) external returns (uint24 version) {
        uint256 length = publicKey.length;
        if (length == 0) revert EmptyKey();
        if (length > MAX_PUBLIC_KEY_BYTES) revert KeyTooLong(length, MAX_PUBLIC_KEY_BYTES);

        version = _active[msg.sender][kind].version + 1;
        bytes32 keyHash = keccak256(publicKey);
        _active[msg.sender][kind] = ActiveKey({version: version, revoked: false});
        // casting to 'uint64' is safe because block numbers stay far below 2^64
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 blockNumber = uint64(block.number);
        _versions[msg.sender][kind][version] = KeyVersion({keyHash: keyHash, blockNumber: blockNumber});
        emit KeyPublished(msg.sender, kind, version, keyHash, publicKey);
    }

    /// @notice Revoke the caller's active key of `kind`. Publishing a new key re-enables the kind.
    function revokeKey(KeyKind kind) external {
        ActiveKey memory active = _active[msg.sender][kind];
        if (active.version == 0) revert NoKey(msg.sender, kind);
        if (active.revoked) revert KeyAlreadyRevoked(msg.sender, kind);

        _active[msg.sender][kind] = ActiveKey({version: active.version, revoked: true});
        emit KeyRevoked(msg.sender, kind, active.version);
    }

    function activeKey(address account, KeyKind kind) external view returns (uint24 version, bool revoked) {
        ActiveKey memory active = _active[account][kind];
        return (active.version, active.revoked);
    }

    function keyVersion(address account, KeyKind kind, uint24 version)
        external
        view
        returns (KeyVersion memory)
    {
        return _versions[account][kind][version];
    }

    /// @dev Reverts unless `account` has a published, non-revoked key of `kind`; returns its version.
    function _requireActiveKey(address account, KeyKind kind) internal view returns (uint24) {
        ActiveKey memory active = _active[account][kind];
        if (active.version == 0) revert NoKey(account, kind);
        if (active.revoked) revert KeyAlreadyRevoked(account, kind);
        return active.version;
    }
}
