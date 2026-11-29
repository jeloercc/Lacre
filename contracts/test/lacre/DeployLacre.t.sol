// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployLacre} from "../../script/DeployLacre.s.sol";

contract DeployLacreTest is Test {
    function test_run_refusesChainsOtherThanAevumAndTheFork() public {
        DeployLacre script = new DeployLacre();
        vm.chainId(31337);
        vm.expectRevert(bytes("DeployLacre: only Aevum testnet (44005) or make fork (440050)"));
        script.run();
    }

    function test_run_refusesWhenTusd8IsMissing() public {
        DeployLacre script = new DeployLacre();
        vm.chainId(440050);
        vm.expectRevert(bytes("DeployLacre: tUSD8 not found at the Aevum address. Check the RPC."));
        script.run();
    }
}
