// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @notice TEST ONLY. Minimal stand-in for Celo's ERC-8004 Identity Registry: the two getters
 *         `VerificationRegistryV2` reads, with the same behaviour as the deployed registry
 *         (`ownerOf` reverts for an unknown agent, `getAgentWallet` returns address(0) when unset).
 */
contract MockIdentityRegistry {
    error ERC721NonexistentToken(uint256 tokenId);

    mapping(uint256 => address) private _owners;
    mapping(uint256 => address) private _wallets;

    function setAgent(uint256 agentId, address owner_, address wallet_) external {
        _owners[agentId] = owner_;
        _wallets[agentId] = wallet_;
    }

    function ownerOf(uint256 agentId) external view returns (address) {
        address owner_ = _owners[agentId];
        if (owner_ == address(0)) revert ERC721NonexistentToken(agentId);
        return owner_;
    }

    function getAgentWallet(uint256 agentId) external view returns (address) {
        return _wallets[agentId];
    }
}

/**
 * @notice TEST ONLY. A registry that burns all the gas it is given on every call.
 */
contract HostileIdentityRegistry {
    fallback() external {
        while (true) {}
    }
}
