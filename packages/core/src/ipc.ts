/**
 * IPC (Inter-Process Communication) module.
 *
 * Polls a filesystem mailbox for incoming messages from other projects/processes
 * and enqueues them into TinyClaw's message queue. Also drains IPC responses
 * and writes them back to the sender's inbox.
 *
 * Mailbox layout:
 *   ~/.tinyclaw/ipc/<project>/inbox/      ← incoming JSON messages
 *   ~/.tinyclaw/ipc/<project>/processed/  ← handled messages
 */

import fs from 'fs';
import path from 'path';
import { TINYCLAW_HOME } from './config';
import { enqueueMessage } from './queues';
import { getResponsesForChannel, ackResponse } from './queues';
import { log, emitEvent } from './logging';

const IPC_DIR = path.join(TINYCLAW_HOME, 'ipc');
const PROJECT_ID = 'browser-ream';
const IPC_CHANNEL = 'ipc';

let pollTimer: ReturnType<typeof setInterval> | null = null;
let drainTimer: ReturnType<typeof setInterval> | null = null;
let processing = false;

/**
 * Ensure the mailbox directories exist for this project.
 */
function ensureMailbox(): void {
    const dirs = ['inbox', 'processed'];
    for (const dir of dirs) {
        const p = path.join(IPC_DIR, PROJECT_ID, dir);
        if (!fs.existsSync(p)) {
            fs.mkdirSync(p, { recursive: true });
        }
    }
}

/**
 * Ensure a target project's inbox exists so we can write to it.
 */
function ensureTargetInbox(targetProject: string): string {
    const inbox = path.join(IPC_DIR, targetProject, 'inbox');
    if (!fs.existsSync(inbox)) {
        fs.mkdirSync(inbox, { recursive: true });
    }
    return inbox;
}

export interface IpcMessage {
    from: string;
    subject?: string;
    body: string;
    reply_to?: string;
    agent?: string;
    timestamp?: string;
}

/**
 * Scan the inbox for new .json files and enqueue them as TinyClaw messages.
 */
function pollInbox(): void {
    if (processing) return;
    processing = true;

    try {
        const inboxDir = path.join(IPC_DIR, PROJECT_ID, 'inbox');
        if (!fs.existsSync(inboxDir)) return;

        const files = fs.readdirSync(inboxDir)
            .filter(f => f.endsWith('.json'))
            .sort(); // process in order

        for (const file of files) {
            const filePath = path.join(inboxDir, file);
            try {
                const raw = fs.readFileSync(filePath, 'utf8');
                const msg: IpcMessage = JSON.parse(raw);

                if (!msg.from || !msg.body) {
                    log('WARN', `IPC: skipping ${file} — missing 'from' or 'body'`);
                    moveToProcessed(filePath, file);
                    continue;
                }

                // Build the message text — include subject if present
                let messageText = msg.body;
                if (msg.subject) {
                    messageText = `[IPC from ${msg.from}] ${msg.subject}\n\n${msg.body}`;
                } else {
                    messageText = `[IPC from ${msg.from}] ${msg.body}`;
                }

                const messageId = `ipc_${Date.now()}_${file.replace('.json', '')}`;

                const enqueued = enqueueMessage({
                    channel: IPC_CHANNEL,
                    sender: msg.from,
                    message: messageText,
                    messageId,
                    agent: msg.agent,
                });

                if (enqueued) {
                    log('INFO', `IPC: enqueued message from ${msg.from}: ${(msg.subject || msg.body).substring(0, 80)}`);
                    emitEvent('ipc_message_received', { from: msg.from, subject: msg.subject || '', messageId });
                }

                moveToProcessed(filePath, file);
            } catch (err) {
                log('WARN', `IPC: failed to process ${file}: ${(err as Error).message}`);
                moveToProcessed(filePath, file);
            }
        }
    } finally {
        processing = false;
    }
}

/**
 * Move a processed inbox file to the processed directory.
 */
function moveToProcessed(filePath: string, filename: string): void {
    try {
        const dest = path.join(IPC_DIR, PROJECT_ID, 'processed', filename);
        fs.renameSync(filePath, dest);
    } catch {
        // If rename fails (cross-device), copy and delete
        try {
            const dest = path.join(IPC_DIR, PROJECT_ID, 'processed', filename);
            fs.copyFileSync(filePath, dest);
            fs.unlinkSync(filePath);
        } catch {
            // Best effort — leave it
        }
    }
}

/**
 * Check for pending IPC responses and write them back to the sender's inbox.
 */
function drainResponses(): void {
    const responses = getResponsesForChannel(IPC_CHANNEL);
    if (responses.length === 0) return;

    for (const resp of responses) {
        try {
            // The sender field is the originating project name
            const targetProject = resp.sender;
            const targetInbox = ensureTargetInbox(targetProject);

            const responsePayload = {
                from: PROJECT_ID,
                subject: `Re: ${resp.original_message?.substring(0, 80) || 'IPC response'}`,
                body: resp.message,
                timestamp: new Date().toISOString(),
                agent: resp.agent || undefined,
                files: resp.files ? JSON.parse(resp.files) : undefined,
            };

            const filename = `${Date.now()}-${PROJECT_ID}.json`;
            fs.writeFileSync(
                path.join(targetInbox, filename),
                JSON.stringify(responsePayload, null, 2),
            );

            ackResponse(resp.id);
            log('INFO', `IPC: sent response to ${targetProject} (${resp.message.length} chars)`);
            emitEvent('ipc_response_sent', { to: targetProject, responseLength: resp.message.length });
        } catch (err) {
            log('WARN', `IPC: failed to deliver response to ${resp.sender}: ${(err as Error).message}`);
        }
    }
}

/**
 * Start the IPC polling loops.
 * @param inboxIntervalMs  How often to check the inbox (default: 5s)
 * @param drainIntervalMs  How often to drain responses (default: 3s)
 */
export function startIpc(inboxIntervalMs = 5000, drainIntervalMs = 3000): void {
    ensureMailbox();
    log('INFO', `IPC: started (inbox: ${IPC_DIR}/${PROJECT_ID}/inbox/, poll: ${inboxIntervalMs}ms)`);

    // Initial poll
    pollInbox();
    drainResponses();

    // Set up intervals
    pollTimer = setInterval(pollInbox, inboxIntervalMs);
    drainTimer = setInterval(drainResponses, drainIntervalMs);
}

/**
 * Stop the IPC polling loops.
 */
export function stopIpc(): void {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    if (drainTimer) {
        clearInterval(drainTimer);
        drainTimer = null;
    }
    log('INFO', 'IPC: stopped');
}

/**
 * Send an IPC message to another project's inbox.
 * Can be called programmatically from anywhere.
 */
export function sendIpcMessage(targetProject: string, message: IpcMessage): string {
    const targetInbox = ensureTargetInbox(targetProject);
    const filename = `${Date.now()}-${PROJECT_ID}.json`;
    const filePath = path.join(targetInbox, filename);

    const payload = {
        ...message,
        from: message.from || PROJECT_ID,
        timestamp: message.timestamp || new Date().toISOString(),
    };

    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2));
    log('INFO', `IPC: sent message to ${targetProject}: ${(message.subject || message.body).substring(0, 80)}`);
    return filePath;
}
