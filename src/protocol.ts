// Browser-safe contract. Run `npm run sync:protocol` after editing.
import { z } from 'zod';

const id = z.string().min(1).max(128);
const limit = z.number().int().min(1).max(200)
  .optional();
const page = { limit, cursor: z.uuid().optional() };
const title = z.string().trim().min(1).max(512);
const url = z.url({ protocol: /^https?$/ }).max(8192);
const index = z.number().int().nonnegative().optional();
const ids = z
  .array(id)
  .min(1)
  .max(100)
  .refine((v) => new Set(v).size === v.length);
const plan = { planId: z.uuid() };
const moveGroup = z.strictObject({
  parentId: id,
  newFolderTitle: title.optional(),
  ids: z.array(id).min(1).max(2000),
});
export type MoveGroup = z.infer<typeof moveGroup>;
export const inputs = {
  search_bookmarks: z.strictObject({ query: title, ...page }),
  get_bookmark_tree: z.strictObject({
    rootId: id.optional(),
    depth: z.number().int().min(0).max(12)
      .optional(),
    ...page,
  }),
  get_bookmark: z.strictObject({ id }),
  list_folder: z.strictObject({ folderId: id, ...page }),
  get_locked_folders: z.strictObject(page),
  refresh_bookmarks: z.strictObject({}),
  find_duplicates: z.strictObject({ rootId: id.optional(), ...page }),
  list_backups: z.strictObject({ limit }),
  export_bookmarks: z.strictObject({ rootId: id.optional(), format: z.enum(['json', 'html']) }),
  create_bookmark: z.strictObject({
    parentId: id, title, url, index
  }),
  create_folder: z.strictObject({ parentId: id, title, index }),
  update_bookmark: z
    .strictObject({ id, title: title.optional(), url: url.optional() })
    .refine((v) => v.title !== undefined || v.url !== undefined),
  move_bookmark: z.strictObject({ id, parentId: id, index }),
  delete_bookmark: z.strictObject({ id }),
  preview_bulk_move: z.strictObject({
    ids: ids.optional(),
    parentId: id.optional(),
    groups: z.array(moveGroup).min(1).max(100).optional(),
  }).refine((v) => {
    if (!v.groups) return !!v.ids && !!v.parentId;
    const selected = v.groups.flatMap((g) => g.ids);
    return !v.ids && !v.parentId && selected.length <= 2000
      && new Set(selected).size === selected.length;
  }),
  apply_bulk_move: z.strictObject(plan),
  preview_delete_folder: z.strictObject({ id }),
  apply_delete_folder: z.strictObject(plan),
  preview_delete_folders: z.strictObject({ ids }),
  apply_delete_folders: z.strictObject(plan),
  create_backup: z.strictObject({}),
  restore_backup: z.strictObject({ backupId: z.string().regex(/^backup_\d{1,20}$/) }),
};
export type Method = keyof typeof inputs;
export const methods = Object.keys(inputs) as [Method, ...Method[]];
export const readOnly = new Set<Method>([
  'search_bookmarks',
  'get_bookmark_tree',
  'get_bookmark',
  'list_folder',
  'get_locked_folders',
  'refresh_bookmarks',
  'find_duplicates',
  'list_backups',
  'export_bookmarks',
  'preview_bulk_move',
  'preview_delete_folder',
  'preview_delete_folders',
]);
export const mayRequestApproval = new Set<Method>([
  'delete_bookmark',
  'apply_bulk_move',
  'apply_delete_folder',
  'apply_delete_folders',
  'restore_backup',
]);
export const codes = z.enum([
  'NOT_CONNECTED',
  'AUTH_FAILED',
  'INVALID_INPUT',
  'NOT_FOUND',
  'LOCKED_FOLDER',
  'PROTECTED_ROOT',
  'PERMISSION_DENIED',
  'APPROVAL_REQUIRED',
  'USER_DENIED',
  'CONFLICT',
  'TIMEOUT',
  'OUTCOME_UNKNOWN',
  'INTERNAL_ERROR',
]);
export type Code = z.infer<typeof codes>;
export class Fault extends Error {
  constructor(
    public readonly code: Code,
    message: string = code
  ) {
    super(message);
  }
}
export const MAX_BYTES = 256 * 1024;
export const hex = z.string().regex(/^[0-9a-f]{64}$/);
export const portSchema = z.number().int().min(1024).max(65535);
const v = z.literal(1);
const frame = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ v, ...shape });
export const wire = z.discriminatedUnion('type', [
  frame({ type: z.literal('hello'), client: hex }),
  frame({ type: z.literal('challenge'), server: hex, proof: hex }),
  frame({ type: z.literal('proof'), proof: hex, writes: z.boolean() }),
  frame({ type: z.literal('ready') }),
  frame({ type: z.literal('heartbeat') }),
  frame({
    type: z.literal('request'),
    id: z.uuid(),
    method: z.enum(methods),
    params: z.record(z.string(), z.unknown()),
  }),
  frame({
    type: z.literal('approval_request'),
    id: z.uuid(),
    hash: hex,
    summary: z.string().max(512),
  }),
  frame({
    type: z.literal('approval_decision'),
    id: z.uuid(),
    hash: hex,
    approved: z.boolean(),
  }),
  frame({ type: z.literal('result'), id: z.uuid(), result: z.record(z.string(), z.unknown()) }),
  frame({
    type: z.literal('error'), id: z.uuid(), code: codes, message: z.string().max(512)
  }),
]);
export type Frame = z.infer<typeof wire>;
export function decode(text: string): Frame {
  if (new TextEncoder().encode(text).length > MAX_BYTES) throw new Fault('INVALID_INPUT');
  return wire.parse(JSON.parse(text));
}
export function transcript(role: 'server' | 'extension', client: string, server: string): string {
  return `keeporganizedai:mcp:v1:${role}:${client}:${server}`;
}
