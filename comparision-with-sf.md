*** ModelIdentifier***

  ---
  1. Where it lives

  ┌──────────┬──────────────────────────────────────────────────┬───────────────────────────────────┐
  │          │                   This project                   │             Your MVP              │
  ├──────────┼──────────────────────────────────────────────────┼───────────────────────────────────┤
  │ Location │ libs/api-interfaces/src/models/llm.ts            │ src/shared/llm/model.types.ts     │
  ├──────────┼──────────────────────────────────────────────────┼───────────────────────────────────┤
  │ Why      │ Shared lib — frontend AND backend both import it │ Single app — only backend uses it │
  └──────────┴──────────────────────────────────────────────────┴───────────────────────────────────┘

  In this project the enum is in a shared library because the frontend needs to know available models too (to show a model selector UI). In your
   MVP there's no frontend, so keeping it inside the backend is fine.

  ---
  2. The enum values

  ┌────────────┬──────────────────────────────────────────────────────┬─────────────────────────┐
  │            │                     This project                     │        Your MVP         │
  ├────────────┼──────────────────────────────────────────────────────┼─────────────────────────┤
  │ Values     │ actual API strings ('gpt-4o-mini', 'gemini-2.5-pro') │ also actual API strings │
  ├────────────┼──────────────────────────────────────────────────────┼─────────────────────────┤
  │ Difference │ None — same approach                                 │                         │
  └────────────┴──────────────────────────────────────────────────────┴─────────────────────────┘

  ---
  3. What's attached to the enum

  This is the biggest difference:

  This project has LlmSelection — model + reasoning bundled together:
  interface LlmSelection {
    model: ModelIdentifier;
    reasoningEffort: 'off' | 'low' | 'high';  // for o1, claude thinking, etc.
  }

  Your MVP doesn't have this — you don't need reasoning control yet.

  ---
  4. LlmInfoDto — this project exposes model metadata to the frontend

  interface LlmInfoDto {
    identifier: ModelIdentifier;
    label: string;
    isEUServer: boolean;        // GDPR compliance flag
    isFastLlm: boolean;
    isVisionModel: boolean;
    supportsReasoning: boolean;
    providerGroup: LlmProviderGroup;
  }

  Your MVP has similar info inside ModelRegistryEntry but it never leaves the backend. This project serializes it and sends it to the frontend
  so users can pick a model in the UI.

  ---
  Summary

  Your MVP setup is a simplified but structurally identical version of this project's approach. The core pattern is the same. What this project
  adds on top are things driven by real product needs: UI model selection, GDPR/EU server awareness, and reasoning effort control — none of
  which you need yet.
