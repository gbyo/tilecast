# Plugin moderation

A Plugin Manifest API 3 plugin can send untrusted input to a review queue
that the host owns. A person approves or rejects each item before the plugin
uses it. This document is the contract. The [ADR](adr/plugin-model-v3.md),
section 13a, records the decision.

Moderation is a bounded review queue. It is not a workflow engine. An item
has one decision, and the only change after an approval is a takedown.

## Declaration

A plugin declares its queues in `moderation`, at most 8:

```json
{
  "services": ["moderation.submit@1", "moderation.promote@1"],
  "access": {
    "capabilities": [
      {
        "name": "review",
        "title": "Review submissions",
        "description": "Approve, reject, and take down photos."
      }
    ]
  },
  "moderation": [
    {
      "id": "photos",
      "title": "Photo submissions",
      "reviewer": "review",
      "pendingRetentionDays": 14,
      "maxPending": 500,
      "media": { "connection": "photos" },
      "fields": [
        {
          "key": "caption",
          "label": "Caption",
          "control": "text",
          "maxLength": 200
        },
        {
          "key": "email",
          "label": "Email",
          "control": "text",
          "maxLength": 120,
          "personal": { "retentionDays": 30 }
        }
      ]
    }
  ]
}
```

- `id` matches `^[a-z][a-z0-9_]{0,31}$` and never changes.
- `fields` has 1 to 16 fields of the plugin profile. A field that holds
  personal data declares `personal`.
- `reviewer` is a [plugin capability](plugin-api-v3.md#plugin-capabilities)
  of the same plugin. A person who holds it decides and takes down items.
- `pendingRetentionDays` is from 1 to 30. A pending item older than this
  expires.
- `maxPending` is at most 10,000. The default is 1,000.
- `media` names the connection declaration that item images come through.
- A plugin that declares a queue declares `moderation.submit@1`, and only
  such a plugin does. `moderation.promote@1` needs a queue with `media`.

## Submission

`moderation.submit@1` has two methods:

- `submit` adds one item: the queue, the plugin's stable `itemId` (at most
  80 characters), an optional instance and `source`, the field values, and
  at most 4 `https` image addresses with a connection record of the queue's
  connection declaration. A repeated `itemId` changes nothing and returns
  the stored item. The host refuses an item larger than 16 KiB and a
  submission to a full queue.
- `withdraw` withdraws a pending item.

The host validates the values against the queue's fields. It imports each
image as a private plugin asset through the connection, with the same
checks, retries, and quota as
[feed images](plugin-feeds.md#remote-images). A failed import keeps the item
and records a stable code.

Public input reaches a queue only through the plugin. A `public` webhook is
an input of this kind: see [Plugin webhooks](plugin-webhooks.md).

## Decision

A reviewer decides in Studio, at most 50 items in one request. The host
calls `HandleModeration` with the reviewer as the actor, and records the
decision only when the hook succeeds. The hook has 5 seconds. One result is
recorded for each item:

| Code               | Meaning                                      |
| ------------------ | -------------------------------------------- |
| (none)             | The decision is recorded.                    |
| `item_not_pending` | Another person decided first, or it expired. |
| `item_not_found`   | The item does not exist.                     |
| `hook_failed`      | The hook failed. The item stays pending.     |

The states are `pending`, `approved`, `rejected`, `expired`, `withdrawn`,
and `taken_down`.

## Promotion

`moderation.promote@1/promote` returns the private plugin asset of one
imported image of an approved item, by its position. The hook can also
promote during its approval of that item. The asset records the item it
came from. A feed field with `pluginAsset` or `PlayerState.PluginAssets`
names it. See [plugin asset fields](plugin-feeds.md#plugin-asset-fields).

An image that the approval hook promotes stays unavailable to Players until
the approval transaction commits. If the hook fails, the reviewer can try
again, but the image stays private.

## Takedown

A reviewer can take down an approved item, with an optional note of at most
500 characters. In one transaction the host:

1. Records the takedown.
2. Revokes every asset promoted from the item.
3. Withdraws the screen grants of those assets. Their digests join the
   [purge list](plugin-feeds.md#withdrawal-and-the-purge-list).
4. Queues the `taken_down` decision for the hook in the
   [delivery queue](plugin-delivery.md).

The asset stops at once, also when the hook fails. The delivery engine
retries the hook until it succeeds. The hook must give the same result for
the same item again. The queue shows the takedowns that wait for the hook.
The delivery stores only the item identity. Each attempt reads the current
item fields, so personal data that the host erased does not return in a retry.

## Retention

- A pending item expires after the queue's `pendingRetentionDays`.
- The field values, note, and images of a decided or expired item are
  deleted 7 days after the decision.
- The decision record is deleted 90 days after the decision. An approved
  item with an unrevoked promoted asset stays, so it can be taken down.
- A personal field also follows its own retention.
- An Owner can export or erase the items of one person. See
  [personal data](plugin-api-v3.md#personal-data).

Audit events record the queue, the item, and the decision. They never hold
a field value.

## Studio

A plugin with queues gets a **Moderation** page below its route. It lists
each queue with its pending count, and the items of one state, oldest first,
at most 50 at a time.

| Route                                                                          | Capability                     |
| ------------------------------------------------------------------------------ | ------------------------------ |
| `GET /api/v1/plugins/{pluginId}/moderation`                                    | `plugins.use`                  |
| `GET /api/v1/plugins/{pluginId}/moderation/{queueId}/items`                    | `plugins.use` and the reviewer |
| `GET /api/v1/plugins/{pluginId}/moderation/{queueId}/items/{itemId}/media/{n}` | `plugins.use` and the reviewer |
| `POST /api/v1/plugins/{pluginId}/moderation/{queueId}/decisions`               | `plugins.use` and the reviewer |
| `POST /api/v1/plugins/{pluginId}/moderation/{queueId}/items/{itemId}/takedown` | `plugins.use` and the reviewer |

Each `POST` also needs the CSRF token.

## Not in this phase

Installed WebAssembly plugins do not have moderation yet. A queue has no
assignment, escalation, or multi-step approval.
