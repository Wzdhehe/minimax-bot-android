# v15-lease QA tooling

Run from the QA worktree with explicit `--root` so the same fixture can test V14 baseline and a later V15 integration worktree:

```bash
node dsh-go/tooling/bunny-reliability/v15-lease/run.mjs \
  --root <worktree> --out <evidence-dir> --label <label> --expect baseline|fixed|none
```

- `lib/android-model.mjs`: deterministic source-derived model of BunnyBrowser/BrowserLease/BrowserPage (no Kotlin/JVM toolchain in sandbox).
- `lib/product.mjs`: imports real `bunny-browser.mjs`, extracts and executes real `createApprovalQueue` from `bunny-preview.mjs`, checks 59 source anchors and hashes.
- `lib/scenarios.mjs`: S01-S21 scenarios, B01-B04 blocked entries and N01 V15 retest placeholder.
- `run.mjs`: environment/HEAD/anchors/results capture and evidence output.

See `docs/research/v15-lease/` for reports, defect reproductions and V15 retest plan.
