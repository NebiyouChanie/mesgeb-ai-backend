***model entry and model registry***
✅ 1. Add new model → ONE place

Just add:

[ModelIdentifier.NEW_MODEL]: { ... }

👉 Done. No other code changes.

✅ 2. Add fallback → ONE line
providers: [
  { provider: 'google', ... },
  { provider: 'openai', ... }
]
✅ 3. Provider-agnostic system

Your app doesn’t care:

Google
OpenAI
Local

👉 It just uses the registry.