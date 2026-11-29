// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Lacre} from "../src/lacre/Lacre.sol";

/// @notice Deploys Lacre against the real tUSD8. Only on Aevum testnet (44005) or `make fork` (440050):
///         there is no mock token path, so Lacre can never be deployed against a token anyone can mint.
///
///   make deploy-lacre-fork                       # throwaway impersonated deployer, local fork only
///   make deploy-lacre-aevum ACCOUNT=<keystore>   # the user's keystore; legacy transactions
contract DeployLacre is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant AEVUM_CHAIN = 44005;
    uint256 constant FORK_CHAIN = 440050;

    function run() external returns (Lacre lacre) {
        require(
            block.chainid == AEVUM_CHAIN || block.chainid == FORK_CHAIN,
            "DeployLacre: only Aevum testnet (44005) or make fork (440050)"
        );
        require(
            AEVUM_TUSD8.code.length > 0, "DeployLacre: tUSD8 not found at the Aevum address. Check the RPC."
        );

        vm.startBroadcast();
        lacre = new Lacre(IERC20(AEVUM_TUSD8));
        vm.stopBroadcast();

        console.log("chainId ", block.chainid);
        console.log("token   ", AEVUM_TUSD8);
        console.log("Lacre   ", address(lacre));
    }
}
