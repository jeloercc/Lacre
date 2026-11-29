// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LacreTestBase} from "./LacreTestBase.sol";
import {KeyKind, LacreTypes} from "../../src/lacre/LacreTypes.sol";

contract KeyRegistryTest is LacreTestBase {
    bytes constant NEW_KEY = "rotated key v2";

    function test_publishKey_firstVersionStoresHashAndBlockAndEmitsFullKey() public {
        vm.roll(1234);
        vm.expectEmit(true, true, true, true, address(lacre));
        emit LacreTypes.KeyPublished(stranger, KeyKind.Encryption, 1, keccak256(NEW_KEY), NEW_KEY);
        uint24 version = _publish(stranger, KeyKind.Encryption, NEW_KEY);

        assertEq(version, 1);
        (uint24 active, bool revoked) = lacre.activeKey(stranger, KeyKind.Encryption);
        assertEq(active, 1);
        assertFalse(revoked);
        LacreTypes.KeyVersion memory kv = lacre.keyVersion(stranger, KeyKind.Encryption, 1);
        assertEq(kv.keyHash, keccak256(NEW_KEY));
        assertEq(kv.blockNumber, 1234);
    }

    function test_publishKey_rotationCreatesNewVersionAndKeepsOldOne() public {
        uint24 version = _publish(merchant, KeyKind.Signing, NEW_KEY);

        assertEq(version, 2);
        (uint24 active,) = lacre.activeKey(merchant, KeyKind.Signing);
        assertEq(active, 2);
        assertEq(lacre.keyVersion(merchant, KeyKind.Signing, 1).keyHash, keccak256(MERCHANT_SIGNING_KEY));
        assertEq(lacre.keyVersion(merchant, KeyKind.Signing, 2).keyHash, keccak256(NEW_KEY));
    }

    function test_publishKey_kindsAreIndependent() public {
        (uint24 signing,) = lacre.activeKey(payer, KeyKind.Signing);
        (uint24 encryption,) = lacre.activeKey(payer, KeyKind.Encryption);
        assertEq(signing, 0);
        assertEq(encryption, 1);
    }

    function test_publishKey_revertsOnEmptyKey() public {
        vm.prank(stranger);
        vm.expectRevert(LacreTypes.EmptyKey.selector);
        lacre.publishKey(KeyKind.Encryption, "");
    }

    function test_publishKey_revertsOnOversizedKey() public {
        uint256 max = lacre.MAX_PUBLIC_KEY_BYTES();
        bytes memory tooLong = new bytes(max + 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.KeyTooLong.selector, max + 1, max));
        lacre.publishKey(KeyKind.Encryption, tooLong);
    }

    function test_revokeKey_marksActiveVersionRevokedAndEmits() public {
        vm.expectEmit(true, true, true, true, address(lacre));
        emit LacreTypes.KeyRevoked(payer, KeyKind.Encryption, 1);
        vm.prank(payer);
        lacre.revokeKey(KeyKind.Encryption);

        (uint24 active, bool revoked) = lacre.activeKey(payer, KeyKind.Encryption);
        assertEq(active, 1);
        assertTrue(revoked);
    }

    function test_revokeKey_revertsWithoutKey() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NoKey.selector, stranger, KeyKind.Signing));
        lacre.revokeKey(KeyKind.Signing);
    }

    function test_revokeKey_revertsWhenAlreadyRevoked() public {
        vm.startPrank(payer);
        lacre.revokeKey(KeyKind.Encryption);
        vm.expectRevert(
            abi.encodeWithSelector(LacreTypes.KeyAlreadyRevoked.selector, payer, KeyKind.Encryption)
        );
        lacre.revokeKey(KeyKind.Encryption);
        vm.stopPrank();
    }

    function test_revokeKey_strangerCannotTouchSomeoneElsesKey() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NoKey.selector, stranger, KeyKind.Encryption));
        lacre.revokeKey(KeyKind.Encryption);

        (, bool revoked) = lacre.activeKey(payer, KeyKind.Encryption);
        assertFalse(revoked);
    }

    function test_publishKey_afterRevocationCreatesActiveNewVersion() public {
        vm.prank(payer);
        lacre.revokeKey(KeyKind.Encryption);
        uint24 version = _publish(payer, KeyKind.Encryption, NEW_KEY);

        (uint24 active, bool revoked) = lacre.activeKey(payer, KeyKind.Encryption);
        assertEq(version, 2);
        assertEq(active, 2);
        assertFalse(revoked);
    }
}
