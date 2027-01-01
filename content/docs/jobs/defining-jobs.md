---
title: Defining jobs
description: Define typed background jobs with schemas, handlers, retries, and lifecycle hooks.
section: Jobs
order: 2
---

# Defining jobs

Use `defineJob()` to create a reusable job handle. A job definition describes the payload, defaults, and handler; dispatching is done from the returned handle.

## Quick start

    import { defineJob } from 'omni-svelte/queue';
    import { z } from 'zod';

    export const resizeImage = defineJob({
      name: 'resize-image',
      queue: 'images',
      schema: z.object({
        fileId: z.string(),
        width: z.number().int().positive()
      }),
      attempts: 3,
      backoff: { type: 'exponential', delay: '2s' },
      timeout: '30s',

      async handle({ data, attempt, job, signal, meta }) {
        // data is typed from schema
        // signal aborts when timeout is reached
        return { fileId: data.fileId, width: data.width, attempt };
      },

      async completed({ data, result }) {
        console.log('Resized', data.fileId, result);
      },

      async failed({ data, error, attempts }) {
        console.error('Resize failed', data.fileId, attempts, error);
      }
    });

## Job options

| Option      | Description                                                                       |
| ----------- | --------------------------------------------------------------------------------- |
| `name`      | Unique job name (required).                                                       |
| `schema`    | Optional payload schema with `parse()`. Validates before enqueue.                 |
| `queue`     | Queue name (defaults to configured default queue).                                |
| `attempts`  | Max attempts (default `3`).                                                       |
| `backoff`   | Retry delay: number (ms), `'5s'`, or `{ type: 'fixed' \| 'exponential', delay }`. |
| `timeout`   | Max run time (ms number or duration string like `'30s'`).                         |
| `uniqueFor` | Deduplicate identical payloads for a window.                                      |
| `handle`    | Job handler (required).                                                           |
| `completed` | Optional success hook.                                                            |
| `failed`    | Optional final-failure hook.                                                      |

## Handler context

`handle()` receives:

    async handle({ data, attempt, job, signal, meta }) {
      // data    - typed payload
      // attempt - 1-based attempt number
      // job     - job record (id, queue, status, timestamps, ...)
      // signal  - AbortSignal (aborted on timeout)
      // meta    - optional metadata passed at dispatch time
    }

Use `signal` for cancellable work:

    async handle({ data, signal }) {
      await fetch(url, { signal });
    }

## Validation

When `schema` is provided, payloads are validated before the job is enqueued. Invalid payloads throw `ValidationError`.

    await resizeImage.dispatch({ fileId: '1', width: -1 });
    // throws ValidationError

## Metadata and adoption context

Jobs can carry arbitrary metadata for app context (tenant, request, actor):

    await resizeImage.dispatch({ fileId: 'img_1', width: 800 }, {
      meta: { tenantId: 't1', requestId: 'req_1' }
    });

The handler receives it as `meta`, and the record stores it as `job.meta`.
