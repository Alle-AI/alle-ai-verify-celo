// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VerificationRegistryV2} from "../VerificationRegistryV2.sol";

/**
 * @title ReceiptGatedEscrow
 * @notice REFERENCE EXAMPLE, unaudited and not deployed. Shows how a contract that pays out on an
 *         Alle-AI Verify receipt should read `VerificationRegistryV2`.
 *
 *  1. The payer opens a deal and locks the payment. The deal fixes which claim must be checked,
 *     which ERC-8004 agent ID (or 0) the payer asks as, and the weakest verdict it accepts.
 *  2. The payer sends a requester-signed request for that claim and gets a receipt.
 *  3. Payer or payee pins that receipt's `attestationId`, once. A receipt for another claim, another
 *     requester or another agent ID, or one older than the deal, is refused. So is any matching
 *     receipt after the first: model answers vary between runs, so asking again must not help.
 *  4. Anyone releases the payment if the PINNED receipt says AGREE and meets the deal's minimums.
 *     Otherwise the payer takes the money back after the deadline.
 *
 * It never calls `getLatestVerificationByClaim`: anyone can add a newer receipt for the same claim.
 *
 * Limits: a receipt is a second opinion, not proof that the claim is true. The payee relies on the
 * payer to request the check; if the payer never does, the deal ends in a refund. Pin before the
 * deadline: an unpinned receipt does not stop a refund. Use claim text unique to the deal (for
 * example, include an order number): one receipt could otherwise settle two open deals, and pinning
 * reads every receipt written for the claim since the deal opened. The registry stores only a hash
 * of the verdict rule, so this contract sets its own minimums instead of checking that rule.
 */
contract ReceiptGatedEscrow {
    struct Deal {
        address payer;             // Funds the deal and must be the receipt's requester
        address payee;
        uint256 amount;            // Zero once released or refunded
        bytes32 claimHash;
        uint256 requesterAgentId;  // Exact ERC-8004 agent ID the receipt must carry (0 = none)
        uint256 firstReceiptId;    // Receipts with a lower ID were written before the deal opened
        uint64 deadline;
        uint16 minAgreementBps;
        uint8 minModelCount;
        bool pinned;               // Needed because 0 is a valid attestation ID
        uint256 attestationId;
    }

    VerificationRegistryV2 public immutable registry;
    Deal[] private _deals;

    event Opened(uint256 indexed dealId, address indexed payer, address indexed payee, bytes32 claimHash);
    event ReceiptPinned(uint256 indexed dealId, uint256 indexed attestationId);
    event Released(uint256 indexed dealId, uint256 amount);
    event Refunded(uint256 indexed dealId, uint256 amount);

    error InvalidDeal();
    error NotAParty();
    error AlreadyPinned();
    error NotPinned();
    error AlreadySettled();
    error ClaimMismatch();
    error RequesterMismatch();
    error AgentIdMismatch();
    error ReceiptOlderThanDeal();
    error NotFirstReceipt(uint256 firstAttestationId);
    error VerdictNotAccepted();
    error DeadlineNotReached();
    error PaymentOwed();
    error TransferFailed();

    constructor(VerificationRegistryV2 registry_) {
        registry = registry_;
    }

    function open(
        address payee,
        bytes32 claimHash,
        uint256 requesterAgentId,
        uint16 minAgreementBps,
        uint8 minModelCount,
        uint64 deadline
    ) external payable returns (uint256 dealId) {
        if (msg.value == 0 || payee == address(0) || claimHash == bytes32(0) || deadline <= block.timestamp) {
            revert InvalidDeal();
        }
        dealId = _deals.length;
        _deals.push(
            Deal({
                payer: msg.sender,
                payee: payee,
                amount: msg.value,
                claimHash: claimHash,
                requesterAgentId: requesterAgentId,
                firstReceiptId: registry.totalVerifications(),
                deadline: deadline,
                minAgreementBps: minAgreementBps,
                minModelCount: minModelCount,
                pinned: false,
                attestationId: 0
            })
        );
        emit Opened(dealId, msg.sender, payee, claimHash);
    }

    /// @notice Fix the one receipt this deal will be settled on. Cannot be changed afterwards.
    function pinReceipt(uint256 dealId, uint256 attestationId) external {
        Deal storage deal = _deals[dealId];
        if (msg.sender != deal.payer && msg.sender != deal.payee) revert NotAParty();
        if (deal.amount == 0) revert AlreadySettled();
        if (deal.pinned) revert AlreadyPinned();

        // Compare the receipt with the deal's own record. An unsigned receipt has requester 0.
        VerificationRegistryV2.VerificationReceipt memory receipt = registry.getVerification(attestationId);
        if (receipt.claimHash != deal.claimHash) revert ClaimMismatch();
        if (receipt.requester != deal.payer) revert RequesterMismatch();
        if (receipt.requesterAgentId != deal.requesterAgentId) revert AgentIdMismatch();
        if (attestationId < deal.firstReceiptId) revert ReceiptOlderThanDeal();

        // Only the first matching receipt counts, so neither side can wait for an answer it prefers.
        uint256[] memory ids = registry.getAttestationIdsByClaim(deal.claimHash);
        for (uint256 i = 0; i < ids.length && ids[i] < attestationId; i++) {
            if (ids[i] < deal.firstReceiptId) continue;
            VerificationRegistryV2.VerificationReceipt memory earlier = registry.getVerification(ids[i]);
            if (earlier.requester == deal.payer && earlier.requesterAgentId == deal.requesterAgentId) {
                revert NotFirstReceipt(ids[i]);
            }
        }

        deal.pinned = true;
        deal.attestationId = attestationId;
        emit ReceiptPinned(dealId, attestationId);
    }

    /// @notice Pay the payee if the pinned receipt meets the deal's terms. Receipts are immutable.
    function release(uint256 dealId) external {
        Deal storage deal = _deals[dealId];
        uint256 amount = deal.amount;
        if (amount == 0) revert AlreadySettled();
        if (!deal.pinned) revert NotPinned();

        if (!_meetsTerms(deal)) revert VerdictNotAccepted();

        deal.amount = 0;
        emit Released(dealId, amount);
        _send(deal.payee, amount);
    }

    /// @notice Return the money to the payer after the deadline, unless the pinned receipt earned the payment.
    function refund(uint256 dealId) external {
        Deal storage deal = _deals[dealId];
        uint256 amount = deal.amount;
        if (amount == 0) revert AlreadySettled();
        if (block.timestamp <= deal.deadline) revert DeadlineNotReached();
        if (deal.pinned && _meetsTerms(deal)) revert PaymentOwed();

        deal.amount = 0;
        emit Refunded(dealId, amount);
        _send(deal.payer, amount);
    }

    function getDeal(uint256 dealId) external view returns (Deal memory) {
        return _deals[dealId];
    }

    function _meetsTerms(Deal storage deal) private view returns (bool) {
        VerificationRegistryV2.VerificationReceipt memory receipt = registry.getVerification(deal.attestationId);
        return
            receipt.verdict == VerificationRegistryV2.Verdict.AGREE &&
            receipt.agreementBps >= deal.minAgreementBps &&
            receipt.modelCount >= deal.minModelCount;
    }

    function _send(address to, uint256 amount) private {
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
