// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployLacre} from "../../script/DeployLacre.s.sol";
import {Lacre} from "../../src/lacre/Lacre.sol";

/// @notice Runs the deploy script against the REAL tUSD8 on a local fork of Aevum. Nothing is broadcast.
contract DeployLacreForkTest is Test {
    function test_run_deploysLacreWithTheRealTusd8() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        Lacre lacre = new DeployLacre().run();

        assertEq(address(lacre.token()), 0x456569838f1d43009A91ebA4263147Afd7233483);
        assertEq(lacre.MAX_AUTHORIZATION_WINDOW(), 1 hours);
        assertGt(address(lacre).code.length, 0);
    }
}
