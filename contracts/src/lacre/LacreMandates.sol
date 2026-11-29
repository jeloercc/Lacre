// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LacreTypes} from "./LacreTypes.sol";

/// @title LacreMandates
/// @notice Spending limits for an agent wallet, enforced on every Lacre payment it makes (decision 4).
/// @dev Two-step binding: the agent address calls `acceptOwner` from its own wallet; only then can that
///      owner set a mandate. So nobody can turn someone else's address into a (blocked) agent.
///      - Once bound, the address is an agent for good: every payment needs an active mandate.
///      - Revocation is permanent. The owner sets up a new agent at a new address.
///      - Expiry blocks payments while expired; the same owner can renew it with `setMandate`.
///      - The daily cap counts per fixed UTC day (`block.timestamp / 1 days`), resetting at 00:00 UTC.
///      Outside Lacre, the agent's only real cap is its wallet balance.
abstract contract LacreMandates is LacreTypes {
    uint256 private constant DAY = 1 days;

    mapping(address agent => AgentRecord) private _agents;
    mapping(address agent => Mandate) private _mandates;
    mapping(address agent => mapping(address merchant => bool)) private _allowedMerchants;
    mapping(address agent => DailySpend) private _spend;

    modifier onlyActiveOwner(address agent) {
        _checkActiveOwner(agent);
        _;
    }

    /// @notice Called by the agent address itself: accept `owner_` as the only account that can set its
    ///         mandate. One-time: the agent can never accept a different owner.
    function acceptOwner(address owner_) external {
        if (owner_ == address(0) || owner_ == msg.sender) revert InvalidOwner();
        if (_agents[msg.sender].owner != address(0)) revert OwnerAlreadyAccepted(msg.sender);

        _agents[msg.sender] = AgentRecord({owner: owner_, hasMandate: false, revoked: false});
        emit AgentOwnerAccepted(msg.sender, owner_);
    }

    /// @notice Set or renew the agent's caps (6-decimal tUSD8 units) and expiry (unix seconds).
    /// @dev Today's spending is kept across a change or renewal: lowering the daily cap below what was
    ///      already spent today blocks further payments until 00:00 UTC.
    function setMandate(address agent, uint96 perInvoiceCap, uint96 dailyCap, uint64 expiresAt)
        external
        onlyActiveOwner(agent)
    {
        if (perInvoiceCap == 0 || perInvoiceCap > dailyCap || expiresAt <= block.timestamp) {
            revert InvalidMandate();
        }
        _mandates[agent] = Mandate({perInvoiceCap: perInvoiceCap, dailyCap: dailyCap, expiresAt: expiresAt});
        _agents[agent] = AgentRecord({owner: msg.sender, hasMandate: true, revoked: false});
        emit MandateSet(agent, perInvoiceCap, dailyCap, expiresAt);
    }

    function setMerchantAllowed(address agent, address merchant, bool allowed)
        external
        onlyActiveOwner(agent)
    {
        if (merchant == address(0)) revert ZeroAddress();
        _allowedMerchants[agent][merchant] = allowed;
        emit MerchantAllowed(agent, merchant, allowed);
    }

    /// @notice Permanently stop the agent. Takes effect for the next transaction, and can't be undone.
    function revokeMandate(address agent) external onlyActiveOwner(agent) {
        AgentRecord memory record = _agents[agent];
        _agents[agent] = AgentRecord({owner: record.owner, hasMandate: record.hasMandate, revoked: true});
        emit MandateRevoked(agent);
    }

    function agentOf(address agent) external view returns (AgentRecord memory) {
        return _agents[agent];
    }

    function mandateOf(address agent) external view returns (Mandate memory) {
        return _mandates[agent];
    }

    function isMerchantAllowed(address agent, address merchant) external view returns (bool) {
        return _allowedMerchants[agent][merchant];
    }

    /// @notice What the agent has spent in the current UTC day.
    function spentToday(address agent) external view returns (uint96) {
        DailySpend memory spend = _spend[agent];
        return spend.day == _today() ? spend.spent : 0;
    }

    /// @dev Called before every payment. Ordinary payers (never bound to an owner) pass untouched.
    function _enforceMandate(address payer, address merchant, uint96 amount) internal {
        AgentRecord memory record = _agents[payer];
        if (record.owner == address(0)) return;
        if (record.revoked) revert AgentRevoked(payer);
        if (!record.hasMandate) revert NoMandate(payer);

        Mandate memory mandate = _mandates[payer];
        if (block.timestamp >= mandate.expiresAt) revert MandateExpired(payer, mandate.expiresAt);
        if (!_allowedMerchants[payer][merchant]) revert MerchantNotAllowed(payer, merchant);
        if (amount > mandate.perInvoiceCap) revert OverInvoiceCap(amount, mandate.perInvoiceCap);

        uint64 today = _today();
        DailySpend memory spend = _spend[payer];
        uint256 spentAfter = uint256(spend.day == today ? spend.spent : 0) + amount;
        if (spentAfter > mandate.dailyCap) revert OverDailyCap(spentAfter, mandate.dailyCap);
        // casting to 'uint96' is safe because spentAfter <= mandate.dailyCap, itself a uint96
        // forge-lint: disable-next-line(unsafe-typecast)
        _spend[payer] = DailySpend({day: today, spent: uint96(spentAfter)});
    }

    function _checkActiveOwner(address agent) private view {
        AgentRecord memory record = _agents[agent];
        if (record.owner == address(0) || record.owner != msg.sender) {
            revert NotAgentOwner(agent, msg.sender);
        }
        if (record.revoked) revert AgentRevoked(agent);
    }

    function _today() private view returns (uint64) {
        // casting to 'uint64' is safe because a day count fits easily in 64 bits
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp / DAY);
    }
}
