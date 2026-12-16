// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/**
 * @notice The two read methods of Celo's ERC-8004 Identity Registry that this contract relies on.
 * @dev Signatures taken from the verified `IdentityRegistryUpgradeable` implementation behind
 *      0x8004A169FB4a3325136EB29fA0ceB6D2e539a432 (Celo Mainnet) and
 *      0x8004A818BFB912233c491871b3d84c89A494BD9e (Celo Sepolia).
 */
interface IERC8004IdentityRegistry {
    /// @notice ERC-721 owner of the agent NFT. Reverts if the agent does not exist.
    function ownerOf(uint256 agentId) external view returns (address);

    /// @notice The agent's wallet. Setting it needs a signature from that wallet; it is cleared on transfer.
    function getAgentWallet(uint256 agentId) external view returns (address);
}

/**
 * @title VerificationRegistryV2
 * @author Alle-AI LTD (https://alle-ai.com)
 * @notice Multi-model verification receipts on Celo, with onchain proof of WHO asked for each one.
 * @dev Same owner/attester separation and hash-only storage as `VerificationRegistry` (V1).
 *      New in V2: a receipt can carry a requester authorisation. The requester signs an EIP-712
 *      `VerificationRequest` BEFORE the verdict exists; the attester submits it with the verdict.
 *      The attester cannot invent a requester, and a requester cannot pick a verdict. When the
 *      request names an ERC-8004 agent ID, the requester must control that agent in Celo's
 *      Identity Registry at the time the receipt is written.
 *
 *      Privacy by design: ONLY hashes and consensus metadata are stored. Raw prompts, claims,
 *      user data, or model outputs must NEVER be passed to or stored in this contract.
 *
 *      This contract holds no funds. Its only external calls are read-only (`staticcall`): to the
 *      Identity Registry (gas-capped) and, for smart-account requesters, to ERC-1271 `isValidSignature`.
 */
contract VerificationRegistryV2 is Ownable, EIP712 {
    /// @notice Consensus verdict across evaluated AI models
    enum Verdict {
        AGREE,    // 0: Models reached strong consensus supporting/agreeing on the output
        SPLIT,    // 1: Models diverged / partial agreement
        DISAGREE  // 2: Models rejected / disagreed with the claim or contradicted each other
    }

    /// @notice Tamper-proof verification receipt stored on Celo
    struct VerificationReceipt {
        bytes32 claimHash;         // keccak256 hash of canonical claim/input (never raw text)
        bytes32 resultHash;        // keccak256 hash of multi-model evaluation bundle
        uint256 attesterAgentId;   // ERC-8004 / Self Agent ID of the verifier agent
        uint256 requesterAgentId;  // ERC-8004 agent ID the requester proved control of (0 = none)
        address requester;         // Who signed the request (address(0) = unsigned, Alle-AI's own call)
        uint64 timestamp;          // Block timestamp when receipt was anchored
        uint16 agreementBps;       // Model agreement score in basis points (0 - 10000)
        uint8 modelCount;          // Number of independent AI models consulted (>= 2)
        Verdict verdict;           // Consensus verdict (AGREE, SPLIT, DISAGREE)
    }

    /// @notice What a requester signs (EIP-712) before the verdict exists
    struct VerificationRequest {
        bytes32 claimHash;         // keccak256 hash of the canonical claim being submitted
        address requester;         // The signer (EOA or ERC-1271 smart account)
        uint256 requesterAgentId;  // ERC-8004 agent ID the requester controls, or 0
        uint256 nonce;             // Any value not used before by this requester
        uint256 deadline;          // Unix time after which the request can no longer be recorded
    }

    /// @notice Counters in one call
    struct Stats {
        uint256 totalVerifications;        // Every receipt, signed or not
        uint256 totalRequesterSigned;      // Receipts that carry a valid requester signature
        uint256 distinctRequesters;        // Distinct requester addresses
        uint256 distinctRequesterAgentIds; // Distinct non-zero ERC-8004 agent IDs among requesters
    }

    /// @notice Maximum valid basis points (100.00% = 10,000 bps)
    uint16 public constant MAX_BPS = 10_000;

    /// @notice EIP-712 type hash of `VerificationRequest`
    bytes32 public constant VERIFICATION_REQUEST_TYPEHASH =
        keccak256(
            "VerificationRequest(bytes32 claimHash,address requester,uint256 requesterAgentId,uint256 nonce,uint256 deadline)"
        );

    /// @dev Gas given to each Identity Registry read. The registry is an upgradeable proxy that this
    ///      contract does not control, so a misbehaving one must not be able to burn the whole transaction.
    uint256 private constant REGISTRY_CALL_GAS = 100_000;

    /// @notice Celo ERC-8004 Identity Registry used to check who controls an agent ID
    address public immutable identityRegistry;

    /// @notice Authorized Alle-AI verifier agent wallet permitted to record attestations
    address public attester;

    /// @notice Default ERC-8004 / Self Agent ID associated with the authorized attester
    uint256 public defaultAttesterAgentId;

    /// @notice Number of receipts that carry a valid requester signature
    uint256 public totalRequesterSigned;

    /// @notice Number of requester-signed receipts per requester address
    mapping(address => uint256) public receiptsByRequester;

    /// @notice Number of requester-signed receipts per requester ERC-8004 agent ID
    mapping(uint256 => uint256) public receiptsByRequesterAgentId;

    /// @dev Sequential list of all verification receipts
    VerificationReceipt[] private _receipts;

    /// @dev Mapping from claimHash => array of receipt IDs
    mapping(bytes32 => uint256[]) private _receiptIdsByClaim;

    /// @dev requester => nonce => already used
    mapping(address => mapping(uint256 => bool)) private _usedNonces;

    /// @dev Distinct requester addresses, in order of first receipt
    address[] private _requesters;

    /// @dev Distinct non-zero requester agent IDs, in order of first receipt
    uint256[] private _requesterAgentIds;

    // =========================================================================
    // Events
    // =========================================================================

    /// @notice Emitted whenever a multi-model verification receipt is anchored onchain (same as V1)
    event Attested(
        uint256 indexed attestationId,
        bytes32 indexed claimHash,
        bytes32 indexed resultHash,
        Verdict verdict,
        uint16 agreementBps,
        uint8 modelCount,
        uint256 attesterAgentId,
        address attester,
        uint64 timestamp
    );

    /// @notice Emitted, in addition to `Attested`, when the receipt carries a valid requester signature
    event RequesterAttested(
        uint256 indexed attestationId,
        address indexed requester,
        uint256 indexed requesterAgentId,
        bytes32 claimHash,
        uint256 nonce
    );

    /// @notice Emitted when the owner rotates the authorized attester wallet
    event AttesterUpdated(address indexed previousAttester, address indexed newAttester);

    /// @notice Emitted when the owner updates the default attester agent ID
    event DefaultAgentIdUpdated(uint256 indexed previousAgentId, uint256 indexed newAgentId);

    // =========================================================================
    // Custom Errors
    // =========================================================================

    error UnauthorizedAttester(address caller);
    error InvalidAddress();
    error EmptyClaimHash();
    error EmptyResultHash();
    error AgreementBpsOutOfRange(uint16 providedBps);
    error InsufficientModelCount(uint8 providedCount);
    error AttestationNotFound(uint256 attestationId);
    error ClaimNotAttested(bytes32 claimHash);
    error InvalidRequester();
    error RequesterIsAttester();
    error RequestExpired(uint256 deadline);
    error NonceAlreadyUsed(address requester, uint256 nonce);
    error InvalidRequesterSignature(address requester);
    error RequesterDoesNotControlAgent(address requester, uint256 requesterAgentId);

    // =========================================================================
    // Constructor & Modifiers
    // =========================================================================

    /**
     * @param initialOwner Admin address (Deployer wallet) that can rotate the attester
     * @param initialAttester Authorized Alle-AI agent wallet that submits verification receipts
     * @param initialAgentId Initial ERC-8004 / Self Agent ID of the attester (can be 0 and updated later)
     * @param identityRegistry_ Celo ERC-8004 Identity Registry (must be a deployed contract)
     */
    constructor(
        address initialOwner,
        address initialAttester,
        uint256 initialAgentId,
        address identityRegistry_
    ) Ownable(initialOwner) EIP712("Alle-AI Verify", "2") {
        if (initialAttester == address(0)) revert InvalidAddress();
        if (identityRegistry_.code.length == 0) revert InvalidAddress();
        attester = initialAttester;
        defaultAttesterAgentId = initialAgentId;
        identityRegistry = identityRegistry_;

        emit AttesterUpdated(address(0), initialAttester);
        emit DefaultAgentIdUpdated(0, initialAgentId);
    }

    modifier onlyAttester() {
        if (msg.sender != attester) revert UnauthorizedAttester(msg.sender);
        _;
    }

    // =========================================================================
    // Write Functions (Restricted to Authorized Attester or Owner)
    // =========================================================================

    /**
     * @notice Record a receipt with NO requester signature (Alle-AI's own calls). Same call as V1.
     * @dev Stored with `requester = address(0)` and never counted in any requester total.
     * @param claimHash keccak256 hash of the canonical claim/prompt/journal entry
     * @param resultHash keccak256 hash of the canonical multi-model comparison payload
     * @param verdict Consensus enum (0 = AGREE, 1 = SPLIT, 2 = DISAGREE)
     * @param agreementBps Agreement score in basis points (0 to 10000)
     * @param modelCount Number of AI models evaluated (must be >= 2)
     * @param attesterAgentId ERC-8004 / Self Agent ID (if 0, uses defaultAttesterAgentId)
     * @return attestationId The sequential ID of the newly stored receipt
     */
    function recordVerification(
        bytes32 claimHash,
        bytes32 resultHash,
        Verdict verdict,
        uint16 agreementBps,
        uint8 modelCount,
        uint256 attesterAgentId
    ) external onlyAttester returns (uint256 attestationId) {
        attestationId = _record(
            claimHash,
            resultHash,
            verdict,
            agreementBps,
            modelCount,
            attesterAgentId,
            address(0),
            0
        );
    }

    /**
     * @notice Record a receipt together with the requester's signed authorisation.
     * @dev Reverts unless: the request is not expired, the nonce is unused for this requester,
     *      the signature is valid for `request.requester` (ECDSA, or ERC-1271 for smart accounts),
     *      and, when `request.requesterAgentId != 0`, the requester is the owner or the agent wallet
     *      of that agent in the ERC-8004 Identity Registry.
     * @param request The EIP-712 `VerificationRequest` the requester signed
     * @param signature The requester's signature over `hashVerificationRequest(request)`
     * @param resultHash keccak256 hash of the canonical multi-model comparison payload
     * @param verdict Consensus enum (0 = AGREE, 1 = SPLIT, 2 = DISAGREE)
     * @param agreementBps Agreement score in basis points (0 to 10000)
     * @param modelCount Number of AI models evaluated (must be >= 2)
     * @param attesterAgentId ERC-8004 / Self Agent ID (if 0, uses defaultAttesterAgentId)
     * @return attestationId The sequential ID of the newly stored receipt
     */
    function recordRequestedVerification(
        VerificationRequest calldata request,
        bytes calldata signature,
        bytes32 resultHash,
        Verdict verdict,
        uint16 agreementBps,
        uint8 modelCount,
        uint256 attesterAgentId
    ) external onlyAttester returns (uint256 attestationId) {
        address requester = request.requester;
        uint256 requesterAgentId = request.requesterAgentId;

        if (requester == address(0)) revert InvalidRequester();
        // The attester wallet cannot be its own outside requester.
        if (requester == msg.sender) revert RequesterIsAttester();
        if (block.timestamp > request.deadline) revert RequestExpired(request.deadline);
        if (_usedNonces[requester][request.nonce]) revert NonceAlreadyUsed(requester, request.nonce);
        if (
            !SignatureChecker.isValidSignatureNowCalldata(
                requester,
                hashVerificationRequest(request),
                signature
            )
        ) revert InvalidRequesterSignature(requester);
        if (requesterAgentId != 0 && !controlsAgent(requester, requesterAgentId)) {
            revert RequesterDoesNotControlAgent(requester, requesterAgentId);
        }

        _usedNonces[requester][request.nonce] = true;

        attestationId = _record(
            request.claimHash,
            resultHash,
            verdict,
            agreementBps,
            modelCount,
            attesterAgentId,
            requester,
            requesterAgentId
        );

        totalRequesterSigned++;
        if (receiptsByRequester[requester]++ == 0) _requesters.push(requester);
        if (requesterAgentId != 0 && receiptsByRequesterAgentId[requesterAgentId]++ == 0) {
            _requesterAgentIds.push(requesterAgentId);
        }

        emit RequesterAttested(
            attestationId,
            requester,
            requesterAgentId,
            request.claimHash,
            request.nonce
        );
    }

    /**
     * @notice Rotate the authorized attester wallet. Callable only by the contract owner.
     * @param newAttester New agent wallet address
     */
    function setAttester(address newAttester) external onlyOwner {
        if (newAttester == address(0)) revert InvalidAddress();
        address previous = attester;
        attester = newAttester;
        emit AttesterUpdated(previous, newAttester);
    }

    /**
     * @notice Update the default ERC-8004 / Self Agent ID for the attester. Callable only by owner.
     * @param newAgentId Registered onchain agent token ID
     */
    function setDefaultAttesterAgentId(uint256 newAgentId) external onlyOwner {
        uint256 previous = defaultAttesterAgentId;
        defaultAttesterAgentId = newAgentId;
        emit DefaultAgentIdUpdated(previous, newAgentId);
    }

    // =========================================================================
    // Read Functions (Public & Free for Any Agent or User)
    // =========================================================================

    /**
     * @notice The EIP-712 digest a requester signs for `request` on this chain and this contract.
     */
    function hashVerificationRequest(
        VerificationRequest calldata request
    ) public view returns (bytes32) {
        return
            _hashTypedDataV4(
                keccak256(
                    abi.encode(
                        VERIFICATION_REQUEST_TYPEHASH,
                        request.claimHash,
                        request.requester,
                        request.requesterAgentId,
                        request.nonce,
                        request.deadline
                    )
                )
            );
    }

    /**
     * @notice The EIP-712 domain separator (binds signatures to this chain ID and this contract).
     */
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /**
     * @notice Whether `requester` has already used `nonce`.
     */
    function isNonceUsed(address requester, uint256 nonce) external view returns (bool) {
        return _usedNonces[requester][nonce];
    }

    /**
     * @notice Whether `account` is the owner or the agent wallet of ERC-8004 agent `agentId` right now.
     * @dev Returns false (never reverts) if the agent does not exist or the registry misbehaves.
     */
    function controlsAgent(address account, uint256 agentId) public view returns (bool) {
        if (account == address(0)) return false;
        return
            _registryAddress(IERC8004IdentityRegistry.ownerOf.selector, agentId) == account ||
            _registryAddress(IERC8004IdentityRegistry.getAgentWallet.selector, agentId) == account;
    }

    /**
     * @notice Total number of verification receipts anchored in this registry (signed and unsigned).
     */
    function totalVerifications() external view returns (uint256) {
        return _receipts.length;
    }

    /**
     * @notice Number of distinct requester addresses with at least one signed receipt.
     */
    function distinctRequesters() external view returns (uint256) {
        return _requesters.length;
    }

    /**
     * @notice Number of distinct non-zero ERC-8004 agent IDs with at least one signed receipt.
     */
    function distinctRequesterAgentIds() external view returns (uint256) {
        return _requesterAgentIds.length;
    }

    /**
     * @notice All four counters in one call.
     */
    function stats() external view returns (Stats memory) {
        return
            Stats({
                totalVerifications: _receipts.length,
                totalRequesterSigned: totalRequesterSigned,
                distinctRequesters: _requesters.length,
                distinctRequesterAgentIds: _requesterAgentIds.length
            });
    }

    /**
     * @notice A page of requester addresses (in order of first receipt) with their receipt counts.
     */
    function getRequesters(
        uint256 offset,
        uint256 limit
    ) external view returns (address[] memory requesters, uint256[] memory receiptCounts) {
        uint256 total = _requesters.length;
        uint256 count = offset >= total ? 0 : total - offset;
        if (count > limit) count = limit;
        requesters = new address[](count);
        receiptCounts = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            address requester = _requesters[offset + i];
            requesters[i] = requester;
            receiptCounts[i] = receiptsByRequester[requester];
        }
    }

    /**
     * @notice A page of requester ERC-8004 agent IDs (in order of first receipt) with their receipt counts.
     */
    function getRequesterAgentIds(
        uint256 offset,
        uint256 limit
    ) external view returns (uint256[] memory agentIds, uint256[] memory receiptCounts) {
        uint256 total = _requesterAgentIds.length;
        uint256 count = offset >= total ? 0 : total - offset;
        if (count > limit) count = limit;
        agentIds = new uint256[](count);
        receiptCounts = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            uint256 agentId = _requesterAgentIds[offset + i];
            agentIds[i] = agentId;
            receiptCounts[i] = receiptsByRequesterAgentId[agentId];
        }
    }

    /**
     * @notice Fetch a verification receipt by its sequential attestation ID.
     */
    function getVerification(
        uint256 attestationId
    ) external view returns (VerificationReceipt memory) {
        if (attestationId >= _receipts.length) revert AttestationNotFound(attestationId);
        return _receipts[attestationId];
    }

    /**
     * @notice Fetch the latest verification receipt for a specific claimHash.
     */
    function getLatestVerificationByClaim(
        bytes32 claimHash
    ) external view returns (uint256 attestationId, VerificationReceipt memory receipt) {
        uint256[] storage ids = _receiptIdsByClaim[claimHash];
        if (ids.length == 0) revert ClaimNotAttested(claimHash);
        attestationId = ids[ids.length - 1];
        receipt = _receipts[attestationId];
    }

    /**
     * @notice Fetch all attestation IDs recorded for a given claimHash.
     */
    function getAttestationIdsByClaim(
        bytes32 claimHash
    ) external view returns (uint256[] memory) {
        return _receiptIdsByClaim[claimHash];
    }

    /**
     * @notice Fetch up to `limit` most recent verification receipts (newest first).
     */
    function getRecentVerifications(
        uint256 limit
    )
        external
        view
        returns (uint256[] memory attestationIds, VerificationReceipt[] memory receipts)
    {
        uint256 total = _receipts.length;
        uint256 count = limit > total ? total : limit;
        attestationIds = new uint256[](count);
        receipts = new VerificationReceipt[](count);

        for (uint256 i = 0; i < count; i++) {
            uint256 idx = total - 1 - i;
            attestationIds[i] = idx;
            receipts[i] = _receipts[idx];
        }
    }

    // =========================================================================
    // Internal
    // =========================================================================

    function _record(
        bytes32 claimHash,
        bytes32 resultHash,
        Verdict verdict,
        uint16 agreementBps,
        uint8 modelCount,
        uint256 attesterAgentId,
        address requester,
        uint256 requesterAgentId
    ) private returns (uint256 attestationId) {
        if (claimHash == bytes32(0)) revert EmptyClaimHash();
        if (resultHash == bytes32(0)) revert EmptyResultHash();
        if (agreementBps > MAX_BPS) revert AgreementBpsOutOfRange(agreementBps);
        if (modelCount < 2) revert InsufficientModelCount(modelCount);

        uint256 resolvedAgentId = attesterAgentId == 0 ? defaultAttesterAgentId : attesterAgentId;
        uint64 currentTimestamp = uint64(block.timestamp);

        attestationId = _receipts.length;
        _receipts.push(
            VerificationReceipt({
                claimHash: claimHash,
                resultHash: resultHash,
                attesterAgentId: resolvedAgentId,
                requesterAgentId: requesterAgentId,
                requester: requester,
                timestamp: currentTimestamp,
                agreementBps: agreementBps,
                modelCount: modelCount,
                verdict: verdict
            })
        );

        _receiptIdsByClaim[claimHash].push(attestationId);

        emit Attested(
            attestationId,
            claimHash,
            resultHash,
            verdict,
            agreementBps,
            modelCount,
            resolvedAgentId,
            msg.sender,
            currentTimestamp
        );
    }

    /**
     * @dev Gas-capped static read of an `f(uint256) returns (address)` getter on the Identity Registry.
     *      Any failure (revert, out of gas, short or malformed return data) yields address(0).
     */
    function _registryAddress(bytes4 selector, uint256 agentId) private view returns (address result) {
        (bool ok, bytes memory ret) = identityRegistry.staticcall{gas: REGISTRY_CALL_GAS}(
            abi.encodeWithSelector(selector, agentId)
        );
        if (!ok || ret.length != 32) return address(0);
        uint256 word = abi.decode(ret, (uint256));
        if (word > type(uint160).max) return address(0);
        result = address(uint160(word));
    }
}
