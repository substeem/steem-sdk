# Changelog

All notable changes to `@substeem/steem-sdk` are documented in this file.

## [1.9.0] - 2026-12-07

### Added
- Expanded `@substeem/steem-sdk/rc` with exact Steem `BigInt` cost & capacity estimators for votes (`estimateVoteCost`, `estimateVoteCapacity`), transfers (`estimateTransferCost`, `estimateTransferCapacity`), `custom_json` operations (`estimateCustomJsonCost`, `estimateCustomJsonCapacity`), and generic `estimateActionCapacity`.
- Added unit and subpath export coverage for the new RC action estimators in `tests/rcTests.ts` and `tests/buildExports.ts`, and updated `README.md`.

## [1.8.1] - 2026-12-07

### Documentation & Tooling
- Documented `@substeem/steem-sdk/rc` (`fetchAccountRcSnapshot`, `estimateReplyCapacity`, `formatRcRefillEta`) in [README.md](README.md).
- Added Section 10 covering `AMM_V1_PRESET`, `migrateCurveToAmm`, AMM swap math, and LP operations to [docs/PROTOCOL_SPEC.md](docs/PROTOCOL_SPEC.md).
- Added `"lint"` and `"typecheck"` scripts to [package.json](package.json) matching CI.
- Added [CHANGELOG.md](CHANGELOG.md).

## [1.8.0] - 2026-12-07

### Added
- `@substeem/steem-sdk/rc` subpath export (also re-exported from root and `@substeem/steem-sdk/math`).
- Pure `BigInt` Steem Resource Credits estimator (`computeCurrentRcMana`, `computeResourceCost`, `estimateCommentCost`, `estimateReplyCapacity`, `formatRcRefillEta`, `parseTotalVestingMicroVests`).
- Cached parallel RPC snapshot fetcher `fetchAccountRcSnapshot` (static cache for `get_resource_params`, 60s TTL cache for `get_resource_pool` and `total_vesting_shares`) with `clearRcSnapshotCache`.
- Dedicated RC unit test suite (`tests/rcTests.ts`).

## [1.7.1] - 2026-12-07

### Documentation
- Added SteemForge overview and subpath reference in [README.md](README.md).
- Added end-to-end launchpad and indexer integration guide in [docs/FORGE_QUICKSTART.md](docs/FORGE_QUICKSTART.md).

## [1.7.0] - 2026-12-07

### Added
- `@substeem/steem-sdk/forge` deterministic Layer-1 token launchpad and constant-product bonding curve SDK (`CPMM_V1_PRESET`, `quoteBuy`, `quoteSell`, `buildLaunchOp`, `buildBuyOps`, `buildSellOp`, `buildTransferOp`, `buildBeneficiaryHook`).
- Post-graduation real-reserve AMM migration, swaps, LP add/remove/transfer operations, and permanent `@null` LP lock (`AMM_V1_PRESET`, `migrateCurveToAmm`, `quoteAmmBuy`, `quoteAmmSell`, `quoteLpAdd`, `quoteLpRemove`).
- Deterministic block/transaction reducer (`applyForgeTransaction`), canonical serialization & Web Crypto SHA-256 snapshot verification (`computeForgeStateHash`), and SSR-safe Keychain helper (`broadcastForgeOpsWithKeychain`).
- Protocol specification (`docs/PROTOCOL_SPEC.md`) and `tests/forgeTests.ts`.

## [1.6.1] - 2026-12-07

### Fixed
- Hardened `Transaction` signing/invalidation, RPC failover retries, key validation, `PrivateKey.fromString`, `chainMath` formatting, RC price curve helpers, and feed reranker edge cases with expanded coverage tests.

## [1.6.0] - 2026-11-29

### Added
- Typed `BridgeAPI` (`client.bridge`), concise op builders (`ops`), browser/local signers (`@substeem/steem-sdk/wallet`), shared bundle chunking across subpaths, and protocol audit fixes.
