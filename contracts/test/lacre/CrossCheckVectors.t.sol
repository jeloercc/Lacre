// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LacreTestBase} from "./LacreTestBase.sol";

/// @dev Test vectors shared with packages/lacre-crypto/test/vectors.test.ts. Values were computed with
///      `cast keccak` / `cast abi-encode`; both sides hard-code them, so a change on either side fails.
contract CrossCheckVectorsTest is LacreTestBase {
    /// keccak256 of the 256 bytes 0x00, 0x01, ..., 0xff.
    bytes32 constant CIPHERTEXT_0_TO_255_HASH =
        0xdc924469b334aed2a19fac7252e9961aea41f8d91996366029dbe0884229bf36;
    address constant VECTOR_MERCHANT = 0x1111111111111111111111111111111111111111;
    bytes32 constant VECTOR_SALT = 0x2222222222222222222222222222222222222222222222222222222222222222;
    /// keccak256(abi.encode(VECTOR_MERCHANT, VECTOR_SALT)).
    bytes32 constant VECTOR_INVOICE_ID = 0xf4f69ba108f6504dc58f181a5b843d353a4b9b2ec8149a50e0822656df2c3a8c;

    function _bytes0To255() internal pure returns (bytes memory out) {
        out = new bytes(256);
        for (uint256 i = 0; i < 256; i++) {
            out[i] = bytes1(uint8(i));
        }
    }

    function test_vector_keccakOfCiphertextMatchesTypeScript() public pure {
        assertEq(keccak256(_bytes0To255()), CIPHERTEXT_0_TO_255_HASH);
    }

    /// keccak256 of 2,174 bytes (a 1-block ciphertext) where byte i = i % 256.
    bytes32 constant ONE_BLOCK_PATTERN_HASH =
        0x178a558c177cfd56ba670da712638cda2380ef1960c2e2a774e48d255875c0f0;

    function _oneBlockPattern() internal pure returns (bytes memory out) {
        out = new bytes(2174);
        for (uint256 i = 0; i < out.length; i++) {
            out[i] = bytes1(uint8(i % 256));
        }
    }

    function test_vector_contractStoresTheSameCiphertextHash() public {
        vm.prank(merchant);
        bytes32 id = lacre.createInvoice(keccak256("vector"), payer, PRICE, _oneBlockPattern(), SIGNATURE);
        assertEq(lacre.invoiceOf(id).ciphertextHash, ONE_BLOCK_PATTERN_HASH);
    }

    function test_vector_invoiceIdMatchesTypeScript() public view {
        assertEq(lacre.invoiceId(VECTOR_MERCHANT, VECTOR_SALT), VECTOR_INVOICE_ID);
    }
}
