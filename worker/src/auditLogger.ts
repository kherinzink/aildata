// ============================================================================
// Worker Audit Logger Utility
// Records security and administrative events to the immutable audit_logs table
// ============================================================================

const MAX_AUDIT_METADATA_BYTES = 4096;

function serializeBoundedMetadata(metadata?: Record<string, any> | null): string | null {
  if (!metadata) return null;
  try {
    const json = JSON.stringify(metadata);
    if (json.length <= MAX_AUDIT_METADATA_BYTES) {
      return json;
    }
    return JSON.stringify({
      truncated: true,
      originalBytes: json.length,
      preview: json.slice(0, MAX_AUDIT_METADATA_BYTES - 128)
    });
  } catch {
    return JSON.stringify({ serializationError: true });
  }
}

export async function recordAuditLog(
  db: D1Database,
  actor: { id?: string; email?: string } | null,
  action: string,
  targetId?: string | null,
  metadata?: Record<string, any> | null,
  request?: Request
): Promise<void> {
  try {
    // Trust only Cloudflare's edge-populated CF-Connecting-IP header (never spoofable X-Forwarded-For)
    const ip = request?.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
    const serializedMeta = serializeBoundedMetadata(metadata);

    await db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_email, action, target_id, metadata, ip_address) 
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      actor?.id || null,
      actor?.email || 'unauthenticated',
      action,
      targetId || null,
      serializedMeta,
      ip
    ).run();
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}
