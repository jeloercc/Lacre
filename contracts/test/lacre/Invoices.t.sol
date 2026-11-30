// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LacreTestBase} from "./LacreTestBase.sol";
import {KeyKind, InvoiceStatus, LacreTypes} from "../../src/lacre/LacreTypes.sol";

contract InvoicesTest is LacreTestBase {
    bytes32 constant SALT = keccak256("random 32-byte salt from the merchant's client");
    uint256 constant INVOICE_SLOTS = 3;

    function test_invoiceId_isKeccakOfMerchantAndSalt() public view {
        assertEq(lacre.invoiceId(merchant, SALT), keccak256(abi.encode(merchant, SALT)));
    }

    function test_createInvoice_storesFieldsAndEmitsCiphertextAndSignature() public {
        bytes32 expectedId = lacre.invoiceId(merchant, SALT);
        vm.roll(777);
        vm.expectEmit(true, true, true, true, address(lacre));
        emit LacreTypes.InvoiceCreated(
            expectedId, merchant, payer, PRICE, 1, 1, keccak256(CIPHERTEXT), CIPHERTEXT, SIGNATURE
        );
        bytes32 id = _create(SALT, payer, PRICE);

        assertEq(id, expectedId);
        LacreTypes.Invoice memory inv = lacre.invoiceOf(id);
        assertEq(inv.merchant, merchant);
        assertEq(inv.createdBlock, 777);
        assertEq(uint8(inv.status), uint8(InvoiceStatus.Open));
        assertEq(inv.signingKeyVersion, 1);
        assertEq(inv.payer, payer);
        assertEq(inv.amount, PRICE);
        assertEq(inv.ciphertextHash, keccak256(CIPHERTEXT));
    }

    function test_createInvoice_writesExactlyThreeStorageSlots() public {
        vm.record();
        _create(SALT, payer, PRICE);
        (, bytes32[] memory writes) = vm.accesses(address(lacre));

        assertEq(_unique(writes), INVOICE_SLOTS, "invoice must use exactly 3 slots");
    }

    function test_createInvoice_storesCurrentKeyVersionAfterRotation() public {
        _publish(merchant, KeyKind.Signing, "merchant ml-dsa-65 public key v2");
        bytes32 id = _create(SALT, payer, PRICE);
        assertEq(lacre.invoiceOf(id).signingKeyVersion, 2);
    }

    function test_createInvoice_revertsWithoutSigningKey() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NoKey.selector, stranger, KeyKind.Signing));
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);
    }

    function test_createInvoice_revertsWithRevokedSigningKey() public {
        vm.prank(merchant);
        lacre.revokeKey(KeyKind.Signing, 1);
        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(LacreTypes.KeyAlreadyRevoked.selector, merchant, KeyKind.Signing)
        );
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);
    }

    function test_createInvoice_revertsOnDuplicateId() public {
        bytes32 id = _create(SALT, payer, PRICE);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.InvoiceExists.selector, id));
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);
    }

    function test_createInvoice_anotherMerchantCannotClaimTheSameId() public {
        bytes32 id = _create(SALT, payer, PRICE);
        _publish(stranger, KeyKind.Signing, "stranger ml-dsa-65 key");
        vm.prank(stranger);
        bytes32 strangerId = lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);

        assertTrue(strangerId != id);
        assertEq(lacre.invoiceOf(id).merchant, merchant);
    }

    function test_createInvoice_revertsOnZeroPayer() public {
        vm.prank(merchant);
        vm.expectRevert(LacreTypes.ZeroAddress.selector);
        lacre.createInvoice(SALT, address(0), PRICE, CIPHERTEXT, SIGNATURE);
    }

    function test_createInvoice_revertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(LacreTypes.ZeroAmount.selector);
        lacre.createInvoice(SALT, payer, 0, CIPHERTEXT, SIGNATURE);
    }

    function test_createInvoice_revertsWhenPayerHasNoEncryptionKey() public {
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NoKey.selector, stranger, KeyKind.Encryption));
        lacre.createInvoice(SALT, stranger, PRICE, CIPHERTEXT, SIGNATURE);
    }

    function test_createInvoice_revertsWhenPayerEncryptionKeyRevoked() public {
        vm.prank(payer);
        lacre.revokeKey(KeyKind.Encryption, 1);
        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(LacreTypes.KeyAlreadyRevoked.selector, payer, KeyKind.Encryption)
        );
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);
    }

    // ---------- size limits (decision 1) ----------

    function test_sizeLimits_matchTheMeasuredValuesSharedWithLacreCrypto() public view {
        assertEq(lacre.SIGNATURE_BYTES(), 3309);
        assertEq(lacre.MIN_CIPHERTEXT_BYTES(), 2174);
        assertEq(lacre.MAX_CIPHERTEXT_BYTES(), 17534);
    }

    function _expectCiphertextRejected(uint256 length) internal {
        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(LacreTypes.InvalidCiphertextLength.selector, length, 2174, 17534)
        );
        lacre.createInvoice(SALT, payer, PRICE, new bytes(length), SIGNATURE);
    }

    function _expectSignatureRejected(uint256 length) internal {
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.InvalidSignatureLength.selector, length, 3309));
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, new bytes(length));
    }

    function test_createInvoice_revertsOnEmptyCiphertext() public {
        _expectCiphertextRejected(0);
    }

    function test_createInvoice_revertsOnTruncatedCiphertext() public {
        _expectCiphertextRejected(2173);
    }

    function test_createInvoice_revertsOnOversizedCiphertext() public {
        _expectCiphertextRejected(17535);
    }

    function test_createInvoice_acceptsTheSmallestAndLargestCiphertext() public {
        vm.startPrank(merchant);
        lacre.createInvoice(keccak256("min"), payer, PRICE, new bytes(2174), SIGNATURE);
        lacre.createInvoice(keccak256("max"), payer, PRICE, new bytes(17534), SIGNATURE);
        vm.stopPrank();
    }

    function test_createInvoice_revertsOnEmptySignature() public {
        _expectSignatureRejected(0);
    }

    function test_createInvoice_revertsOnTruncatedSignature() public {
        _expectSignatureRejected(3308);
    }

    function test_createInvoice_revertsOnOversizedSignature() public {
        _expectSignatureRejected(3310);
    }

    function test_createInvoice_revertsWhenActiveSigningVersionRevokedAfterRotation() public {
        _publish(merchant, KeyKind.Signing, "merchant ml-dsa-65 public key v2");
        vm.prank(merchant);
        lacre.revokeKey(KeyKind.Signing, 2);
        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(LacreTypes.KeyAlreadyRevoked.selector, merchant, KeyKind.Signing)
        );
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);
    }

    // ---------- cancellation ----------

    function test_cancelInvoice_marksCancelledAndEmitsWritingOneSlot() public {
        bytes32 id = _create(SALT, payer, PRICE);
        vm.expectEmit(true, true, false, false, address(lacre));
        emit LacreTypes.InvoiceCancelled(id, merchant);
        vm.record();
        vm.prank(merchant);
        lacre.cancelInvoice(id);
        (, bytes32[] memory writes) = vm.accesses(address(lacre));

        assertEq(uint8(lacre.invoiceOf(id).status), uint8(InvoiceStatus.Cancelled));
        assertEq(_unique(writes), 1, "cancel only rewrites slot 1");
    }

    function test_cancelInvoice_revertsForNonMerchant() public {
        bytes32 id = _create(SALT, payer, PRICE);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.NotMerchant.selector, stranger, merchant));
        lacre.cancelInvoice(id);
    }

    function test_cancelInvoice_revertsForUnknownInvoice() public {
        bytes32 unknown = lacre.invoiceId(merchant, SALT);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.UnknownInvoice.selector, unknown));
        lacre.cancelInvoice(unknown);
    }

    function test_cancelInvoice_revertsWhenPaid() public {
        bytes32 id = _create(SALT, payer, PRICE);
        _pay(payer, payerKey, id);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AlreadyPaid.selector, id));
        lacre.cancelInvoice(id);
    }

    function test_cancelInvoice_revertsWhenCancelledTwice() public {
        bytes32 id = _create(SALT, payer, PRICE);
        vm.startPrank(merchant);
        lacre.cancelInvoice(id);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.AlreadyCancelled.selector, id));
        lacre.cancelInvoice(id);
        vm.stopPrank();
    }

    function test_cancelledInvoice_cannotBePaid() public {
        bytes32 id = _create(SALT, payer, PRICE);
        vm.prank(merchant);
        lacre.cancelInvoice(id);
        _payExpectRevert(
            payer, payerKey, id, abi.encodeWithSelector(LacreTypes.AlreadyCancelled.selector, id)
        );
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_cancelledInvoice_idCannotBeReused() public {
        bytes32 id = _create(SALT, payer, PRICE);
        vm.prank(merchant);
        lacre.cancelInvoice(id);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(LacreTypes.InvoiceExists.selector, id));
        lacre.createInvoice(SALT, payer, PRICE, CIPHERTEXT, SIGNATURE);
    }

    function testFuzz_createInvoice_anySaltAndAmount(bytes32 salt, uint96 amount) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        bytes32 id = _create(salt, payer, amount);

        assertEq(id, keccak256(abi.encode(merchant, salt)));
        assertEq(lacre.invoiceOf(id).amount, amount);
    }

    function _unique(bytes32[] memory slots) private pure returns (uint256 count) {
        for (uint256 i = 0; i < slots.length; i++) {
            bool seen = false;
            for (uint256 j = 0; j < i; j++) {
                if (slots[j] == slots[i]) seen = true;
            }
            if (!seen) count++;
        }
    }
}
