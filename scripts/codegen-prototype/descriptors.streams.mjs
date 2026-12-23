// PROTOTYPE — single-source descriptors for the STREAMING host methods, proving
// the §3.2 `kind:'stream'` projection (AsyncGenerator<Event, Result>).
//
// Two real streaming surfaces, transcribed from the hand-written wrappers:
//   - contribute  (src/contribute.ts  → protocolStream('protocol-contribute','run',[opts]))
//   - llm:chat    (src/llm.ts          → invokeStream('llm:chat', req))
// Both bottom out at consumeStream over the same transport; the catalog name
// `scheme:method` maps to `protocol-${scheme}` + method, so a generated
// invokeStream() wrapper is byte-equivalent to each hand-written generator.
//
// R3-994 (SDK #210 landed): contribute:run's recovery inputs and its error's
// recovery/openPR are the typed wrapper's own fields now — the exception note
// is removed. Honest residue: the params half is gate-checked by
// verify-lockstep (the host mirror's paramsSchema); the error member's
// recovery/openPR half is a transcription, guarded by no gate (the old
// "runs ahead" note was its only marker).

export const types = {
  // ── contribute ──────────────────────────────────────────────────────────────
  ContributeMode: {
    description: 'The save strategy. `direct` requires the first-party `contribute:direct` capability.',
    schema: { type: 'string', enum: ['pr', 'direct'] },
  },
  RecoveryAction: {
    description: 'The recovery a recoverable save error offers (CONTRIBUTE_SPEC §12).',
    schema: { type: 'string', enum: ['retry', 'use-different-name', 'open-pr', 'switch-to-pr', 'refresh-and-retry'] },
  },
  OpenPRResumeContext: {
    description: 'Identifiers for the open-pr resume (CT-6): the pushed branch whose PR is missing.',
    schema: obj({ pushOwner: str(), repository: str(), branchName: str(), base: str(), head: str() }),
  },
  ContributionResult: {
    description: 'The settled outcome (the stream’s return value).',
    schema: {
      type: 'object',
      required: ['commitSha', 'treeSha', 'branchName', 'mode'],
      properties: {
        prUrl: { type: 'string' },
        prNumber: { type: 'number' },
        commitSha: { type: 'string' },
        treeSha: { type: 'string' },
        branchName: { type: 'string' },
        mode: { type: 'string', enum: ['direct-commit', 'new-branch-pr', 'extend-existing'] },
      },
    },
  },
  ContributionEvent: {
    description: 'A stage emitted as the contribution runs (progress only — never token or blobs).',
    schema: {
      oneOf: [
        obj({ stage: konst('auth-check') }),
        obj({ stage: konst('diff-compute') }),
        obj({ stage: konst('permission-check') }),
        obj({ stage: konst('install-required'), targetOwner: str(), targetRepo: str(), installUrl: str() }),
        obj({ stage: konst('conflict-check') }),
        obj({ stage: konst('fork-prepare'), forkOwner: str(), alreadyExists: bool() }),
        obj({ stage: konst('upload-blob'), path: str(), index: num(), total: num() }),
        obj({ stage: konst('create-tree') }),
        obj({ stage: konst('create-commit') }),
        obj({ stage: konst('create-branch'), branchName: str() }),
        obj({ stage: konst('create-pr') }),
        obj({ stage: konst('pr-updated'), prNumber: num(), prUrl: str(), commitSha: str() }),
        obj({ stage: konst('commit-pushed'), ref: str(), commitSha: str() }),
        obj({ stage: konst('done'), commitSha: str(), prUrl: opt(str()), prNumber: opt(num()) }),
        obj({
          stage: konst('error'),
          message: str(),
          recoverable: bool(),
          recovery: opt(ref('RecoveryAction')),
          openPR: opt(ref('OpenPRResumeContext')),
        }),
      ],
    },
  },

  // ── llm:chat ────────────────────────────────────────────────────────────────
  ChatRole: {
    description: 'Who authored a message.',
    schema: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
  },
  ContentPart: {
    description: 'A part of a message.',
    schema: {
      oneOf: [obj({ type: konst('text'), text: str() }), obj({ type: konst('image'), mimeType: str(), data: str() })],
    },
  },
  ChatMessage: {
    description: 'One message in a ChatRequest.',
    schema: {
      type: 'object',
      required: ['role', 'content'],
      properties: { role: ref('ChatRole'), content: arr(ref('ContentPart')) },
    },
  },
  ToolDef: {
    description: 'A tool the model may call — honored only when `features.tools`.',
    schema: {
      type: 'object',
      required: ['name', 'inputSchema'],
      properties: { name: str(), description: opt(str()), inputSchema: { type: 'record' } },
    },
  },
  ChatDelta: {
    description: 'One streamed chunk.',
    schema: {
      oneOf: [
        obj({ type: konst('text-delta'), text: str() }),
        obj({ type: konst('tool-call'), id: str(), name: str(), input: { type: 'unknown' } }),
        obj({ type: konst('usage'), inputTokens: num(), outputTokens: num() }),
      ],
    },
  },
  ChatResult: {
    description: 'The terminal value of the chat stream.',
    schema: {
      type: 'object',
      required: ['stopReason'],
      properties: { stopReason: { type: 'string', enum: ['end', 'length', 'tool', 'filtered'] } },
    },
  },
};

// 'network' was listed here but is a phantom: the host registry has no such code,
// the llm:chat handler remaps network faults at the boundary, and nothing in the
// SDK client throws it — grep proves zero producers. Removed when the R3-166
// host descriptor-set lockstep leg measured the SDK error unions against the
// host's closed ERROR_CODES registry.
const STREAM_ERRORS = ['forbidden', 'auth-required', 'invalid', 'unknown'];

export const methods = [
  {
    name: 'contribute:run',
    // The gate's declared minimum (`contribute:any` — open a PR; site-main
    // actionGate escalates `mode:'direct'` to `contribute:direct` via
    // capabilityFor). Was transcribed `contribute:self`, a capability the host
    // gate never declared — found by reading this descriptor against the host
    // gate table while the R3-166 descriptor-set gate was being built, before
    // any gate was wired; nothing mechanical guarded this field at the time, so
    // the same drift could have recurred green (the gap is recorded on PR #174).
    // The doc string below already said `contribute:any`; only the field was
    // stale.
    capability: 'contribute:any',
    kind: 'stream',
    doc:
      'Save the current working tree, streaming each stage. Yields ContributionEvents ' +
      'and returns a ContributionResult. mode "direct" needs the `contribute:direct` ' +
      'capability (a `contribute:any` app asking for it is rejected `forbidden`, T11).',
    params: {
      type: 'object',
      required: ['commitMessage'],
      properties: {
        commitMessage: str(),
        mode: ref('ContributeMode'),
        branchName: str(),
        // Was missing here while src/contribute.ts's ContributeOptions carried it —
        // found by the host's descriptor lockstep leg (R3-860): the descriptor
        // dropped a property the wrapper accepts.
        transcriptRequested: {
          type: 'boolean',
          description:
            'CONTRIBUTE_TRANSCRIPT_SPEC §4 R-CT-5: the "Commit session transcript" hint (a boolean request, never bytes).',
        },
        forceUpdateBranch: {
          type: 'boolean',
          description:
            'CONTRIBUTE_SPEC §8.8: update an existing caller-supplied branch; the host lineage gate still decides.',
        },
        refreshFirst: {
          type: 'boolean',
          description:
            'GIT_SERVE_SPEC §8a: git targets only, with mode direct — refresh to the branch head, then commit; refused elsewhere.',
        },
        resume: obj({ kind: konst('open-pr'), context: ref('OpenPRResumeContext') }),
      },
    },
    event: ref('ContributionEvent'),
    result: ref('ContributionResult'),
    errors: STREAM_ERRORS,
    alias: { fn: 'contribute' }, // object-arg, no positional (matches src/contribute.ts)
  },
  {
    name: 'llm:chat',
    capability: 'llm:chat',
    kind: 'stream',
    doc:
      'Stream a chat completion from whichever provider the user has configured. ' +
      'The app never names a vendor and never sees the key. No provider bound → ' +
      'the stream throws `auth-required` (the SP-7 connect-me prompt).',
    params: {
      type: 'object',
      required: ['messages'],
      properties: {
        messages: arr(ref('ChatMessage')),
        tools: arr(ref('ToolDef')),
        responseFormat: { type: 'string', enum: ['text', 'json'] },
        maxTokens: num(),
        modelHint: { type: 'string', enum: ['fast', 'smart'] },
        // R3-620 (LLM_AND_AGENTS_SPEC §0 editing-session exception): requires
        // `llm:chooseModel`; omit otherwise — the host refuses a frame without it.
        model: {
          ...obj({ providerId: str(), model: str() }),
          description: 'A concrete { providerId, model } pair. Requires llm:chooseModel; omit otherwise.',
        },
        // R3-1122: one of the chosen model's `thinking.levels`.
        thinking: { ...str(), description: "One of the chosen model's thinking levels." },
      },
    },
    event: ref('ChatDelta'),
    result: ref('ChatResult'),
    errors: STREAM_ERRORS,
    alias: { fn: 'chat' },
  },
];

export const family = {
  scheme: 'streams',
  doc: 'Streaming host methods — contribute (UI_AS_APPS §5.1) and llm:chat (LLM_AND_AGENTS_SPEC §8 D5; the SERVICE_PROVIDERS spec is retired, R3-166 §not-in-scope).',
  types,
  methods,
};

// ── tiny schema builders (keep the descriptor readable) ───────────────────────
function obj(properties) {
  const required = Object.entries(properties)
    .filter(([, v]) => !v.__opt)
    .map(([k]) => k);
  const props = Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, strip(v)]));
  return { type: 'object', required, properties: props };
}
function konst(v) {
  return { type: 'string', const: v };
}
function str() {
  return { type: 'string' };
}
function num() {
  return { type: 'number' };
}
function bool() {
  return { type: 'boolean' };
}
function arr(items) {
  return { type: 'array', items };
}
function ref(name) {
  return { $ref: name };
}
function opt(s) {
  return { ...s, __opt: true };
}
function strip({ __opt, ...rest }) {
  return rest;
}
