# 14: Translate phrases and fingerspell unknown words

**Goal:** Let writers turn spoken text into an editable SignText passage using a readable dictionary and alphabet.

**Blocked by:** [13: Compose signs and passages with SignMaker and SignText](13-compose-signs-and-passages.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Tools](../../../docs/spec.md#tools)

## Acceptance Criteria

- [ ] Match normalized terms longest phrase first. Present alternatives in deterministic order and mark unresolved words for correction.
- [ ] Let a Collection admin designate alphabet character-to-Entry mappings. Select an alphabet from authorized mappings, preserve order and spacing, offer variants and flag unmapped characters. Allow replacement of an unresolved word.
- [ ] Transfer the chosen sequence to SignText without publishing. Recheck visibility of source Entries and write access to the target separately. Provide ordinary forms for each step.

## Verification notes

Translate overlapping phrases, a homonym and an unknown word. Fingerspell mixed characters, change a choice and round-trip to a draft. Test a withdrawn source and inaccessible alphabet with JS on and off.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
