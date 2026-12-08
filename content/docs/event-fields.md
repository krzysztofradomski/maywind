---

title: Event fields
description: Attach named values to an event, and use them to split revenue, fails and any other metric by hero, difficulty or anything else you send.
section: Events
order: 1
---

A **field** is a named value on an event: text, a number or true/false. Fields let you ask "revenue by hero" or "fails by
difficulty" without a new event for each answer.

## Sending fields

`progress`, `design`, `purchase`, `earn`, `spend`, `ad` and `error` take an optional last argument of named values:

```ts
maywind.design("shop:open", undefined, { hero: "mage", stage: 3, boss: false });
```

## The rules

- An event carries up to {{fact:max_fields}} fields.
- A field name follows the event-name rule: 1 to 64 characters from letters, digits and `_ . : / -`.
- A value is text, a finite number or true/false. Text is cut to {{fact:max_field_text}} characters.
- The SDK drops an event whose fields break these rules, and warns in the console. The Worker refuses a batch that holds one,
  so the SDK checks first.

The [Event reference](/docs/events/) lists every limit.

## Using fields

- **Break a metric down by a field.** Metrics that take an event name can be split by one of that event's fields. Revenue by
  `hero` and fails by `difficulty` are examples. The seven values that weigh most are drawn and the rest are folded into
  "Other". In the API this is `dim=field` with `field=<name>`.
- **Segment on a field.** A segment rule can compare an event field to a value. See [Segments and cohorts](/docs/analysis/segments/).
- **Read them raw.** In the raw events API and in exports, `fields` is one JSON object. See [Raw events API](/docs/data/raw-events/).

A game's field names are read from its newest events, so a new field appears in the pickers soon after the first event that
carries it.

## Things to know

- Field rules with `>` or `<` match only fields stored as numbers. `=` and `!=` are strict about type, so the text "50" is
  not the number 50. Send numbers as numbers.
- Keep the set of values small. A field with a value that is different on every event cannot be charted.
- Fields cost writes and storage. Send the ones you will split by.
- Do not put personal data in a field. See [Privacy and opt-out](/docs/privacy-and-opt-out/).
