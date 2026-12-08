# Adapter test kit

`runAdapterKit(adapter, options)` checks one provider adapter against the contract in `src/contract/adapter.ts`. Every provider module runs it once. Import it from `@app/connections/testing`.

The kit registers one Vitest case for each check:

- Error mapping for each call the adapter has (`listAccounts`, `publish`, and `refresh`, `revoke`, `deletePost`, `fetchPostMetrics`, `fetchAccountMetrics` when the adapter has them). A read maps a network error to `RetryableError`; a create or delete maps it to `UnknownOutcomeError`. A 401 is `ReconnectNeededError`. A 429 is `RetryableError` with `retryAfterSeconds`. A 5xx is `RetryableError` (a create may also give `UnknownOutcomeError`). Another 4xx is `PermanentError`.
- `secretSchema` round trip through JSON, and it rejects `{}`.
- `listAccounts` returns well-formed candidates with unique ids.
- `videoRules` is consistent for each platform of the adapter.
- `postOptionsSchema` agrees with `describePostOptions`: the defaults parse, each choice parses, a value outside the choices is rejected, a required field is needed.

## Run it

Put the test in the provider module, in a file that Vitest picks up (`packages/*/src/**/*.test.ts`).

```ts
import { runAdapterKit, failingFetch } from "@app/connections/testing";
import { env } from "cloudflare:workers";
import { myAdapter } from "./adapter";
import { myChannel, myCred, myPublishInput } from "./test-support";

runAdapterKit(myAdapter, {
	cred: myCred,
	channel: myChannel,
	publishInput: myPublishInput,
	vendor: (scenario) => ({
		env,
		log: () => undefined,
		now: () => new Date(),
		step: (_name, fn) => fn(),
		sleep: async () => undefined,
		fetch:
			scenario.kind === "ok"
				? async () => Response.json(myVendorSuccessBody)
				: failingFetch(scenario.kind),
	}),
});
```

`vendor` is the fake vendor script. It gets a `scenario` and returns the context the adapter runs with. For `{ kind: "ok" }` return a `fetch` that answers like the vendor. For a failure, `failingFetch(kind)` gives a `fetch` that throws a network error or answers 401, 429 (with `retry-after: 7`), 503 or 400. The adapter calls the vendor only through `ctx.fetch`, so no global mock is needed.

`cred.secret` must pass `adapter.secretSchema`. `channel.platform` is one of `adapter.platforms`. `publishInput` is any valid input for `publish`.

## An adapter with no HTTP

The Fake adapter has no network, so it scripts a failure through its fault switch instead of `fetch`. The scenario carries `operation` (the adapter method) and `creates`, so the script can pick the right fault. See `src/providers/fake/kit.test.ts`. Use `skipErrorMapping: ["listAccounts"]` for a method that has no failure to script.

## Checking the kit itself

`adapterKitCases(adapter, options)` returns the cases as `{ name, run }` without registering them. Run each `run()` and expect a rejection to prove the kit fails on a broken adapter. `src/providers/fake/kit.test.ts` does this with an adapter that lets a raw `TypeError` escape from `publish`.

## Limits of the Fake platform

The Fake's single-use check for refresh tokens and its fault switch are not atomic across isolates: two Workers that read KV at the same moment can both accept one refresh token, and a fault set in one call can be read by a call in another. A fault is global for its call type (`refresh`, `publish`, `revoke`, `metrics`), not per credential. A refresh token joins the in-process used set only after its KV write succeeds, so a KV error does not burn the token. These limits are accepted because the Fake is for development and tests only.
