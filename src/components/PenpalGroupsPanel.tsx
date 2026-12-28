import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import {
  addPenpalGroupMember,
  createPenpalGroup,
  deletePenpalGroup,
  getPenpalGroups,
  PenpalGroup,
  PenpalVolunteer,
  removePenpalGroupMember,
  updatePenpalGroup,
} from '../services/dataService';
import { useTheme } from '../theme/ThemeContext';
import { getGroupColorStyle, PENPAL_GROUP_COLOR_NAMES } from '../theme/groupColors';
import { PenpalGroupBadge } from './PenpalGroupBadge';

interface PenpalGroupsPanelProps {
  /** Directory of volunteer accounts (used to pick members to add). */
  volunteers: PenpalVolunteer[];
  /** Optional preloaded groups from parent to avoid duplicate fetches and stay synced on refresh. */
  groups?: PenpalGroup[];
  /** Optional manage flag paired with preloaded `groups`. */
  canManage?: boolean;
  /** Optional loading indicator paired with preloaded `groups`. */
  loading?: boolean;
  /** Called after any group/membership change so the parent can refresh its directory & groups. */
  onChanged?: () => void | Promise<void>;
}

function ColorSwatches({ value, onSelect, isDark }: { value: string; onSelect: (c: string) => void; isDark: boolean }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {PENPAL_GROUP_COLOR_NAMES.map(name => {
        const c = getGroupColorStyle(name, isDark);
        const selected = value === name;
        return (
          <TouchableOpacity
            key={name}
            accessibilityLabel={`${name} color`}
            onPress={() => onSelect(name)}
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: c.solid,
              borderWidth: selected ? 3 : 1,
              borderColor: selected ? c.text : c.border,
            }}
          />
        );
      })}
    </View>
  );
}

/**
 * Penpal group overview. Analysts/admins can create, recolor, rename, delete groups and assign members.
 * Penpal coordinators get a read-only view of the groups they belong to (including members).
 */
export function PenpalGroupsPanel({
  volunteers,
  groups: propGroups,
  canManage: propCanManage,
  loading: propLoading,
  onChanged,
}: PenpalGroupsPanelProps) {
  const { theme } = useTheme();
  const isControlled = propGroups !== undefined;
  const [internalGroups, setInternalGroups] = useState<PenpalGroup[]>([]);
  const [internalCanManage, setInternalCanManage] = useState(false);
  const [internalLoading, setInternalLoading] = useState(!isControlled);
  const groups = isControlled ? propGroups : internalGroups;
  const canManage = isControlled ? Boolean(propCanManage) : internalCanManage;
  const loading = isControlled ? Boolean(propLoading) : internalLoading;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<string>('blue');

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [addingToId, setAddingToId] = useState<number | null>(null);
  const [memberSearch, setMemberSearch] = useState('');

  const s = useMemo(
    () =>
      StyleSheet.create({
        wrap: { gap: 12 },
        card: { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1, borderRadius: 12, padding: 14, gap: 10 },
        title: { fontSize: 15, fontWeight: '700', color: theme.textPrimary },
        hint: { fontSize: 12, color: theme.textMuted },
        input: { backgroundColor: theme.inputBg, borderColor: theme.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: theme.textPrimary, fontSize: 13, flex: 1, minWidth: 160 },
        row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
        btn: { backgroundColor: theme.primary, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
        btnText: { color: theme.textOnPrimary, fontWeight: '700', fontSize: 12 },
        ghostBtn: { borderColor: theme.border, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: theme.surfaceSubtle },
        ghostText: { color: theme.textSecondary, fontWeight: '600', fontSize: 12 },
        dangerBtn: { borderColor: theme.dangerBorder, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: theme.dangerBg },
        dangerText: { color: theme.dangerText, fontWeight: '700', fontSize: 12 },
        memberRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 4 },
        memberName: { fontSize: 13, color: theme.textPrimary, fontWeight: '600' },
        memberMeta: { fontSize: 11, color: theme.textMuted },
        sectionLabel: { fontSize: 11, fontWeight: '700', color: theme.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
        errorText: { color: theme.dangerText, fontSize: 12 },
      }),
    [theme]
  );

  const load = useCallback(async () => {
    if (isControlled) return;
    setInternalLoading(true);
    setError(null);
    try {
      const res = await getPenpalGroups();
      setInternalGroups(res.groups);
      setInternalCanManage(res.canManage);
    } catch (err: any) {
      setError(err?.message || 'Failed to load groups');
    } finally {
      setInternalLoading(false);
    }
  }, [isControlled]);

  useEffect(() => {
    if (!isControlled) load();
  }, [isControlled, load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (!isControlled) await load();
      await onChanged?.();
    } catch (err: any) {
      setError(err?.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const groupNameById = useMemo(() => new Map(groups.map(g => [g.id, g.name])), [groups]);

  const eligible = useMemo(
    () => volunteers.filter(v => v.role === 'penpal' || v.role === 'penpal_coordinator'),
    [volunteers]
  );
  const ungroupedCoordinators = useMemo(
    () => eligible.filter(v => v.role === 'penpal_coordinator' && !(v.groupIds && v.groupIds.length > 0)),
    [eligible]
  );
  const ungroupedPenpals = useMemo(
    () => eligible.filter(v => v.role === 'penpal' && !(v.groupIds && v.groupIds.length > 0)),
    [eligible]
  );

  const candidatesFor = (g: PenpalGroup) => {
    const memberIds = new Set(g.members.map(m => m.userId));
    const q = memberSearch.trim().toLowerCase();
    const matched = eligible
      .filter(v => !memberIds.has(v.id))
      .filter(v => !q || `${v.name} ${v.email}`.toLowerCase().includes(q));
    return { items: matched.slice(0, 12), total: matched.length };
  };

  return (
    <View style={s.wrap}>
      {error && <Text style={s.errorText}>{error}</Text>}

      {canManage && (
        <View style={s.card}>
          <Text style={s.title}>Create a Group</Text>
          <Text style={s.hint}>
            Groups link penpals with their penpal coordinators. A penpal belongs to one group; a coordinator can belong to several and only sees detainees matched to penpals in their group(s).
          </Text>
          <View style={s.row}>
            <TextInput
              style={s.input}
              placeholder="Group name (e.g., Tuesday Team)"
              placeholderTextColor={theme.placeholder}
              value={newName}
              onChangeText={setNewName}
              maxLength={60}
            />
            <TouchableOpacity
              style={[s.btn, (!newName.trim() || busy) && { opacity: 0.5 }]}
              disabled={!newName.trim() || busy}
              onPress={() =>
                run(async () => {
                  await createPenpalGroup(newName.trim(), newColor);
                  setNewName('');
                })
              }
            >
              <Text style={s.btnText}>+ Create</Text>
            </TouchableOpacity>
          </View>
          <ColorSwatches value={newColor} onSelect={setNewColor} isDark={theme.isDark} />
        </View>
      )}

      {loading ? (
        <ActivityIndicator color={theme.primary} />
      ) : groups.length === 0 ? (
        <View style={s.card}>
          <Text style={s.hint}>
            {canManage ? 'No groups yet. Create one above.' : 'You are not a member of any penpal group yet. Ask an administrator or analyst to add you.'}
          </Text>
        </View>
      ) : (
        groups.map(g => {
          const c = getGroupColorStyle(g.color, theme.isDark);
          const coordinators = g.members.filter(m => m.role === 'penpal_coordinator');
          const penpals = g.members.filter(m => m.role !== 'penpal_coordinator');
          return (
            <View key={g.id} style={[s.card, { borderLeftWidth: 6, borderLeftColor: c.solid, backgroundColor: c.bg, borderColor: c.border }]}>
              <View style={[s.row, { justifyContent: 'space-between' }]}>
                {editingId === g.id ? (
                  <View style={[s.row, { flex: 1 }]}>
                    <TextInput style={s.input} value={editName} onChangeText={setEditName} maxLength={60} />
                    <TouchableOpacity
                      style={s.btn}
                      disabled={busy || !editName.trim()}
                      onPress={() =>
                        run(async () => {
                          await updatePenpalGroup(g.id, { name: editName.trim() });
                          setEditingId(null);
                        })
                      }
                    >
                      <Text style={s.btnText}>Save</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={s.ghostBtn} onPress={() => setEditingId(null)}>
                      <Text style={s.ghostText}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={s.row}>
                    <PenpalGroupBadge name={g.name} color={g.color} />
                    <Text style={s.memberMeta}>
                      {coordinators.length} coordinator(s) • {penpals.length} penpal(s)
                    </Text>
                  </View>
                )}
                {canManage && editingId !== g.id && (
                  <View style={s.row}>
                    <TouchableOpacity
                      style={s.ghostBtn}
                      onPress={() => {
                        setEditingId(g.id);
                        setEditName(g.name);
                      }}
                    >
                      <Text style={s.ghostText}>Rename</Text>
                    </TouchableOpacity>
                    {confirmDeleteId === g.id ? (
                      <>
                        <TouchableOpacity
                          style={s.dangerBtn}
                          disabled={busy}
                          onPress={() =>
                            run(async () => {
                              await deletePenpalGroup(g.id);
                              setConfirmDeleteId(null);
                            })
                          }
                        >
                          <Text style={s.dangerText}>Confirm delete</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.ghostBtn} onPress={() => setConfirmDeleteId(null)}>
                          <Text style={s.ghostText}>Cancel</Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <TouchableOpacity style={s.dangerBtn} onPress={() => setConfirmDeleteId(g.id)}>
                        <Text style={s.dangerText}>Delete</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </View>

              {canManage && (
                <ColorSwatches
                  value={g.color}
                  isDark={theme.isDark}
                  onSelect={color => {
                    if (color !== g.color) run(() => updatePenpalGroup(g.id, { color }));
                  }}
                />
              )}

              {([['Coordinators', coordinators], ['Penpals', penpals]] as const).map(([label, list]) => (
                <View key={label} style={{ gap: 2 }}>
                  <Text style={s.sectionLabel}>{label} ({list.length})</Text>
                  {list.length === 0 && <Text style={s.memberMeta}>None</Text>}
                  {list.map(m => (
                    <View key={m.userId} style={s.memberRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={s.memberName}>
                          {m.name}
                          {m.status !== 'active' ? ' (suspended)' : ''}
                        </Text>
                        <Text style={s.memberMeta}>{m.email}</Text>
                      </View>
                      {canManage && (
                        <TouchableOpacity style={s.ghostBtn} disabled={busy} onPress={() => run(() => removePenpalGroupMember(g.id, m.userId))}>
                          <Text style={s.ghostText}>Remove</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  ))}
                </View>
              ))}

              {canManage && (
                <View style={{ gap: 6 }}>
                  {addingToId === g.id ? (
                    <>
                      <View style={s.row}>
                        <TextInput
                          style={s.input}
                          placeholder="Search penpals or coordinators to add..."
                          placeholderTextColor={theme.placeholder}
                          value={memberSearch}
                          onChangeText={setMemberSearch}
                        />
                        <TouchableOpacity
                          style={s.ghostBtn}
                          onPress={() => {
                            setAddingToId(null);
                            setMemberSearch('');
                          }}
                        >
                          <Text style={s.ghostText}>Done</Text>
                        </TouchableOpacity>
                      </View>
                      {(() => {
                        const { items, total } = candidatesFor(g);
                        if (items.length === 0) {
                          return <Text style={s.memberMeta}>No matching accounts to add.</Text>;
                        }
                        return (
                          <>
                            {items.map(v => {
                              const otherGroups = (v.groupIds || []).filter(id => id !== g.id).map(id => groupNameById.get(id)).filter(Boolean);
                              const willMove = v.role === 'penpal' && otherGroups.length > 0;
                              return (
                                <View key={v.id} style={s.memberRow}>
                                  <View style={{ flex: 1 }}>
                                    <Text style={s.memberName}>
                                      {v.name} <Text style={s.memberMeta}>{v.role === 'penpal_coordinator' ? '• coordinator' : '• penpal'}</Text>
                                    </Text>
                                    <Text style={s.memberMeta}>
                                      {v.email}
                                      {willMove ? ` — moves from ${otherGroups.join(', ')}` : ''}
                                    </Text>
                                  </View>
                                  <TouchableOpacity style={s.btn} disabled={busy} onPress={() => run(() => addPenpalGroupMember(g.id, v.id))}>
                                    <Text style={s.btnText}>+ Add</Text>
                                  </TouchableOpacity>
                                </View>
                              );
                            })}
                            {total > items.length && (
                              <Text style={s.memberMeta}>
                                Showing {items.length} of {total} accounts — type above to search.
                              </Text>
                            )}
                          </>
                        );
                      })()}
                    </>
                  ) : (
                    <TouchableOpacity
                      style={[s.ghostBtn, { alignSelf: 'flex-start' }]}
                      onPress={() => {
                        setAddingToId(g.id);
                        setMemberSearch('');
                      }}
                    >
                      <Text style={s.ghostText}>+ Add members</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>
          );
        })
      )}

      {canManage && ungroupedCoordinators.length > 0 && (
        <View style={[s.card, { backgroundColor: theme.warningBg, borderColor: theme.warningBorder }]}>
          <Text style={[s.title, { color: theme.warningText }]}>
            Coordinators without a group ({ungroupedCoordinators.length})
          </Text>
          <Text style={[s.hint, { color: theme.warningText }]}>
            Ungrouped coordinators see zero detainees in coordination views until added to at least one group:{' '}
            {ungroupedCoordinators.map(c => c.name).join(', ')}
          </Text>
        </View>
      )}

      {canManage && ungroupedPenpals.length > 0 && (
        <View style={s.card}>
          <Text style={s.title}>Penpals without a group ({ungroupedPenpals.length})</Text>
          <Text style={s.hint}>{ungroupedPenpals.map(p => p.name).join(', ')}</Text>
        </View>
      )}
    </View>
  );
}
