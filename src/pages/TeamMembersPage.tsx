import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import {
  Workflow, Plus, X, UserMinus, UserPlus, Search, Crown, Shield,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import UserAvatar from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type Person = {
  id: string;
  full_name: string;
  email: string;
  avatar_url: string | null;
  role: "super_admin" | "admin" | "manager" | "employee" | "intern";
  position: string | null;
  department: string | null;
  manager_id: string | null;
  team?: string | null;          // Accounts / Design / Sales / Projects — set when an admin adds the person to a team
  is_active: boolean;
};

const roleColor = (role: string) => {
  switch (role) {
    case "super_admin": return "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400";
    case "admin":       return "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400";
    case "manager":     return "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400";
    case "employee":    return "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400";
    case "intern":      return "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400";
    default:            return "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400";
  }
};

/** Teams are shown by department. */
const DEPTS = ["Accounts", "Design", "Sales", "Projects"] as const;
const OTHER = "Management & others";
const deptOf = (p: { department: string | null }) => {
  const d = (p.department ?? "").toLowerCase();
  if (/account/.test(d)) return "Accounts";
  if (/design/.test(d)) return "Design";
  if (/sales/.test(d)) return "Sales";
  if (/project/.test(d)) return "Projects";
  return OTHER;
};
/** Admins and super-admins can be a reporting authority too, not only managers. */
const canLead = (p: { role: string; is_active: boolean }) => p.is_active && ["manager", "admin", "super_admin"].includes(p.role);

export default function TeamMembersPage() {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = profile?.role === "admin" || profile?.role === "super_admin";
  const isManager = profile?.role === "manager";

  const [pickerForManagerId, setPickerForManagerId] = useState<string | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [removeMember, setRemoveMember] = useState<{ id: string; name: string } | null>(null);

  const { data: people = [], isLoading } = useQuery({
    queryKey: ["team-people"],
    queryFn: async () => {
      const cols = "id, full_name, email, avatar_url, role, position, department, manager_id, is_active";
      let res = await (supabase as any).from("profiles").select(cols + ", team").order("full_name");
      if (res.error && /team/i.test(res.error.message ?? "")) res = await (supabase as any).from("profiles").select(cols).order("full_name");   // before MAPL_teams_manual.sql
      if (res.error) throw res.error;
      return (res.data ?? []) as Person[];
    },
  });

  const managers = useMemo(
    () => people.filter(canLead),
    [people]
  );

  const teamsByManager = useMemo(() => {
    return managers.map(m => ({
      manager: m,
      members: people.filter(p => p.manager_id === m.id),
    }));
  }, [managers, people]);

  // Anyone (active) who doesn't report to anyone yet — candidates to be added to a team.
  // Managers, admins and super admins can report to someone too.
  const unassigned = useMemo(
    () => people.filter(p => p.is_active && !p.manager_id),
    [people]
  );
  /** Everyone above this person (their manager, that manager's manager …) — they can't be put under them. */
  const chainAbove = (id: string | null) => {
    const out = new Set<string>();
    let cur = id ? people.find(p => p.id === id)?.manager_id ?? null : null;
    while (cur && !out.has(cur)) { out.add(cur); cur = people.find(p => p.id === cur)?.manager_id ?? null; }
    return out;
  };
  // Admin view: one section per team (Accounts / Design / Sales / Projects). Teams exist only
  // when an admin creates them: a reporting authority + the members the admin adds.
  const sections = useMemo(() => {
    const active = people.filter(p => p.is_active);
    const byId = new Map(people.map(p => [p.id, p]));
    return DEPTS.map((dept) => {
      const groups = new Map<string, Person[]>();
      // the team the admin chose; if that isn't saved (team column missing), fall back to the person's department,
      // and anyone else reporting to someone goes under their head's / their own department
      const teamOf = (p: Person) => {
        if (p.team && (DEPTS as readonly string[]).includes(p.team)) return p.team;
        const own = deptOf(p);
        if (own !== OTHER) return own;
        const head = p.manager_id ? byId.get(p.manager_id) : undefined;
        return head && deptOf(head) !== OTHER ? deptOf(head) : DEPTS[0];
      };
      for (const p of active) if (p.manager_id && byId.has(p.manager_id) && teamOf(p) === dept) groups.set(p.manager_id, [...(groups.get(p.manager_id) ?? []), p]);
      const teams = [...groups.entries()].map(([id, members]) => ({ manager: byId.get(id)!, members }))
        .sort((a, b) => b.members.length - a.members.length || a.manager.full_name.localeCompare(b.manager.full_name));
      return { dept, teams, count: teams.reduce((n, t) => n + t.members.length, 0) };
    });
  }, [people]);
  // people not in any team yet (team heads who aren't members of another team aren't listed)
  const notInTeam = useMemo(() => {
    const heads = new Set(people.filter(p => p.manager_id).map(p => p.manager_id));
    return people.filter(p => p.is_active && !p.manager_id && !heads.has(p.id));
  }, [people]);
  const [newTeamDept, setNewTeamDept] = useState<string | null>(null);   // choosing a reporting authority for a new team
  const [pickerDept, setPickerDept] = useState<string | null>(null);

  // For non-admin/manager: identify "my manager" + teammates.
  const myManager = useMemo(
    () => profile?.manager_id ? people.find(p => p.id === profile.manager_id) : null,
    [people, profile?.manager_id]
  );
  const myTeammates = useMemo(
    () => profile?.manager_id
      ? people.filter(p => p.manager_id === profile.manager_id && p.id !== profile.id)
      : [],
    [people, profile?.id, profile?.manager_id]
  );

  const assignMutation = useMutation({
    mutationFn: async ({ memberId, managerId, team }: { memberId: string; managerId: string | null; team?: string | null }) => {
      let { error } = await (supabase as any).from("profiles").update({ manager_id: managerId, team: managerId ? team ?? null : null }).eq("id", memberId);
      if (error && /team/i.test(error.message ?? "")) ({ error } = await (supabase as any).from("profiles").update({ manager_id: managerId }).eq("id", memberId));
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["team-people"] });
      toast.success("Team updated");
      setPickerForManagerId(null);
      setPickerSearch("");
      setRemoveMember(null);
    },
    onError: (e: any) => toast.error("Failed: " + (e?.message ?? "")),
  });

  const filteredPickerOptions = useMemo(() => {
    const q = pickerSearch.toLowerCase();
    return unassigned
      .filter(p => p.id !== pickerForManagerId && !chainAbove(pickerForManagerId).has(p.id))   // no loops
      .filter(p => !q || p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q))
      .sort((a, b) => Number(deptOf(b) === pickerDept) - Number(deptOf(a) === pickerDept) || a.full_name.localeCompare(b.full_name));
  }, [unassigned, pickerSearch, pickerForManagerId, pickerDept, people]);

  return (
    <div className="md:p-6 space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold text-ink-primary flex items-center gap-2">
            <Workflow className="h-6 w-6 text-primary" /> Team Members
          </h2>
          <p className="text-sm text-ink-muted mt-0.5">
            {isAdmin
              ? "Create each team (Accounts, Design, Sales, Projects): choose who it reports to, then add its members."
              : isManager
                ? "Your team — the people who report to you."
                : "Your manager and teammates."}
          </p>
        </div>
        {isAdmin && unassigned.length > 0 && (
          <span className="inline-flex items-center rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 px-3 py-1 text-xs font-medium">
            {unassigned.length} unassigned
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="rounded-xl border border-border bg-card flex items-center justify-center py-16 text-ink-muted text-sm">
          Loading…
        </div>
      ) : isAdmin ? (
        <div className="space-y-8">
          {sections.map(({ dept, teams, count }) => (
            <section key={dept} className="space-y-4">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg font-bold text-ink-primary">{dept}</h3>
                <span className="text-xs text-ink-muted">{teams.length} team{teams.length === 1 ? "" : "s"} · {count} member{count === 1 ? "" : "s"}</span>
                <Button size="sm" variant="outline" className="ml-auto gap-1" onClick={() => setNewTeamDept(dept)}>
                  <Plus className="h-3.5 w-3.5" /> New team
                </Button>
              </div>
              {teams.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-ink-muted">
                  No {dept} team yet — click New team, choose who the team reports to, then add the members.
                </p>
              ) : teams.map(({ manager, members }) => (
                <TeamFlow
                  key={dept + manager.id}
                  manager={manager}
                  members={members}
                  isAdmin
                  onAddMember={() => { setPickerForManagerId(manager.id); setPickerDept(dept); setPickerSearch(""); }}
                  onRemoveMember={(m) => setRemoveMember({ id: m.id, name: m.full_name })}
                />
              ))}
            </section>
          ))}
          {notInTeam.length > 0 && (
            <div className="rounded-xl border border-dashed border-border bg-muted/20 p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-ink-primary">Not in a team yet</h3>
                <span className="text-xs text-ink-muted">{notInTeam.length}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {notInTeam.map(p => (
                  <div key={p.id} className="rounded-lg border border-border bg-card px-3 py-1.5 flex items-center gap-2">
                    <UserAvatar name={p.full_name} avatarUrl={p.avatar_url} size="sm" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-primary truncate">{p.full_name}</p>
                      <p className="text-[11px] text-ink-muted capitalize">{p.role.replace("_", " ")}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : isManager ? (
        // Manager view: only their own team
        (() => {
          const myTeam = teamsByManager.find(t => t.manager.id === profile?.id);
          const ownMembers = myTeam?.members ?? [];
          return (
            <TeamFlow
              manager={profile as any as Person}
              members={ownMembers}
              isAdmin={false}
            />
          );
        })()
      ) : (
        // Employee / intern view
        myManager ? (
          <TeamFlow
            manager={myManager}
            members={[profile as any as Person, ...myTeammates].filter(Boolean) as Person[]}
            isAdmin={false}
            highlightSelfId={profile?.id}
          />
        ) : (
          <EmptyBox
            icon={Workflow}
            title="No team yet"
            text="You haven't been assigned to a manager. An admin can do this from the Team Members page."
          />
        )
      )}

      {/* New team: choose the reporting authority (manager / admin / super admin) */}
      <AnimatePresence>
        {newTeamDept && isAdmin && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/40 z-40" onClick={() => setNewTeamDept(null)} />
            <motion.div initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }} className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[80vh] flex flex-col">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-ink-primary">New {newTeamDept} team — who do they report to?</h3>
                  <button onClick={() => setNewTeamDept(null)} className="text-ink-muted hover:text-ink-primary"><X className="h-5 w-5" /></button>
                </div>
                <ul className="flex-1 overflow-y-auto space-y-1 -mx-2 px-2">
                  {managers
                    .slice().sort((a, b) => Number(deptOf(b) === newTeamDept) - Number(deptOf(a) === newTeamDept) || a.full_name.localeCompare(b.full_name))
                    .map(p => (
                      <li key={p.id}>
                        <button onClick={() => { setPickerForManagerId(p.id); setPickerDept(newTeamDept); setPickerSearch(""); setNewTeamDept(null); }}
                          className="w-full flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted text-left">
                          <UserAvatar name={p.full_name} avatarUrl={p.avatar_url} size="sm" />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-ink-primary truncate">{p.full_name}</p>
                            <p className="text-xs text-ink-muted truncate">{p.department ?? p.email}</p>
                          </div>
                          <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium capitalize", roleColor(p.role))}>{p.role.replace("_", " ")}</span>
                        </button>
                      </li>
                    ))}
                </ul>
                <p className="text-[11px] text-ink-muted">Managers, admins and super admins can be a reporting authority. Next, pick the people who report to them.</p>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Add-member picker (admin) */}
      <AnimatePresence>
        {pickerForManagerId && isAdmin && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/40 z-40" onClick={() => setPickerForManagerId(null)} />
            <motion.div initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }} className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[80vh] flex flex-col">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-ink-primary">Add team member</h3>
                  <button onClick={() => setPickerForManagerId(null)} className="text-ink-muted hover:text-ink-primary">
                    <X className="h-5 w-5" />
                  </button>
                </div>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-muted" />
                  <Input
                    autoFocus
                    placeholder="Search a person…"
                    value={pickerSearch}
                    onChange={(e) => setPickerSearch(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <div className="flex-1 overflow-y-auto -mx-2 px-2">
                  {filteredPickerOptions.length === 0 ? (
                    <p className="text-sm text-ink-muted text-center py-8">
                      {unassigned.length === 0 ? "Everyone is already assigned to a team." : "No matches."}
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {filteredPickerOptions.map(p => (
                        <li key={p.id}>
                          <button
                            onClick={() => assignMutation.mutate({ memberId: p.id, managerId: pickerForManagerId, team: pickerDept })}
                            disabled={assignMutation.isPending}
                            className="w-full flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted text-left transition disabled:opacity-50"
                          >
                            <UserAvatar name={p.full_name} avatarUrl={p.avatar_url} size="sm" />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-ink-primary truncate">{p.full_name}</p>
                              <p className="text-xs text-ink-muted truncate">{p.email}</p>
                            </div>
                            <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium capitalize", roleColor(p.role))}>
                              {p.role}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Remove confirm (admin) */}
      <AnimatePresence>
        {removeMember && isAdmin && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/40 z-40" onClick={() => setRemoveMember(null)} />
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4">
                <h3 className="text-lg font-semibold text-ink-primary">Remove from team?</h3>
                <p className="text-sm text-ink-muted">
                  <span className="font-medium text-ink-primary">{removeMember.name}</span> will no longer report to this manager.
                </p>
                <div className="flex gap-3">
                  <Button variant="outline" className="flex-1" onClick={() => setRemoveMember(null)}>Cancel</Button>
                  <Button
                    variant="destructive"
                    className="flex-1"
                    onClick={() => assignMutation.mutate({ memberId: removeMember.id, managerId: null, team: null })}
                    disabled={assignMutation.isPending}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// =========================================================================
// One manager + team rendered as a flowchart
// =========================================================================
function TeamFlow({
  manager, members, isAdmin, onAddMember, onRemoveMember, highlightSelfId,
}: {
  manager: Person;
  members: Person[];
  isAdmin: boolean;
  onAddMember?: () => void;
  onRemoveMember?: (m: Person) => void;
  highlightSelfId?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 md:p-6">
      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-primary" />
          <span className="text-xs uppercase tracking-wide text-ink-muted font-semibold">
            {manager.role === "manager" ? "Manager" : "Reporting authority"} · {members.length} member{members.length === 1 ? "" : "s"}
          </span>
        </div>
        {isAdmin && (
          <Button size="sm" variant="outline" className="gap-1" onClick={onAddMember}>
            <UserPlus className="h-3.5 w-3.5" /> Add member
          </Button>
        )}
      </div>

      {/* Phone: vertical tree (manager on top, team listed below) */}
      <div className="md:hidden">
        <PersonNode person={manager} isManager fluid />
        {members.length > 0 ? (
          <ul className="mt-3 ml-6 space-y-3 border-l-2 border-border pl-4">
            {members.map((m) => (
              <li key={m.id} className="relative">
                <span className="absolute -left-4 top-1/2 w-4 border-t-2 border-border" />
                <PersonNode
                  person={m}
                  fluid
                  onRemove={isAdmin && onRemoveMember ? () => onRemoveMember(m) : undefined}
                  highlight={highlightSelfId === m.id}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-ink-muted">
            No team members yet{isAdmin ? ". Tap Add member to get started." : "."}
          </p>
        )}
      </div>

      {/* Tablet/desktop: flow chart. The scroll box is plain (not centred) and the chart inside is
          "as wide as it needs, at least the box" — so a wide team scrolls fully left and right
          instead of the first cards being cut off. */}
      <div className="hidden md:block overflow-x-auto pb-2">
      <div className="w-max min-w-full flex flex-col items-center pt-3 px-2">
        {/* Manager card */}
        <PersonNode person={manager} isManager />

        {members.length > 0 && (
          <>
            {/* Vertical drop from manager */}
            <div className="w-px h-6 bg-border" />

            {/* Branches */}
            <div className="flex items-stretch">
              {members.map((m, i) => {
                const isFirst = i === 0;
                const isLast = i === members.length - 1;
                return (
                  <div key={m.id} className="flex flex-col items-center px-3">
                    {/* connector row: half-line(s) + vertical drop */}
                    <div className="flex h-6 w-full">
                      <div className={cn("flex-1", isFirst ? "" : "border-t border-border")} />
                      <div className="w-px bg-border" />
                      <div className={cn("flex-1", isLast ? "" : "border-t border-border")} />
                    </div>
                    <PersonNode
                      person={m}
                      onRemove={isAdmin && onRemoveMember ? () => onRemoveMember(m) : undefined}
                      highlight={highlightSelfId === m.id}
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}

        {members.length === 0 && (
          <p className="mt-4 text-sm text-ink-muted">
            No team members yet{isAdmin ? ". Click Add member to get started." : "."}
          </p>
        )}
      </div>
      </div>
    </div>
  );
}

// =========================================================================
// Single person card in the flow
// =========================================================================
function PersonNode({
  person, isManager, onRemove, highlight, fluid,
}: {
  person: Person;
  fluid?: boolean;
  isManager?: boolean;
  onRemove?: () => void;
  highlight?: boolean;
}) {
  return (
    <div
      className={cn(
        "relative rounded-xl border bg-card px-4 py-3 flex items-center gap-3 shadow-sm",
        fluid ? "w-full" : "min-w-[200px] max-w-[240px]",
        isManager
          ? "border-primary/40 bg-primary/5"
          : highlight
            ? "border-emerald-300 bg-emerald-50 dark:bg-emerald-900/10"
            : "border-border"
      )}
    >
      <UserAvatar name={person.full_name} avatarUrl={person.avatar_url} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          {isManager && <Crown className="h-3 w-3 text-primary shrink-0" />}
          <p className="text-sm font-medium text-ink-primary truncate">{person.full_name}</p>
        </div>
        <p className="text-[11px] text-ink-muted truncate">{person.position ?? person.email}</p>
        <span className={cn("inline-flex items-center rounded-full mt-1 px-2 py-0.5 text-[10px] font-medium capitalize", roleColor(person.role))}>
          {person.role}
        </span>
      </div>
      {onRemove && (
        <button
          onClick={onRemove}
          className="absolute -top-2 -right-2 h-7 w-7 rounded-full bg-card border border-border flex items-center justify-center text-ink-muted hover:text-destructive hover:border-destructive shadow-sm"
          title="Remove from team"
        >
          <UserMinus className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

function EmptyBox({ icon: Icon, title, text }: { icon: any; title: string; text: string }) {
  return (
    <div className="rounded-xl border border-border bg-card flex flex-col items-center justify-center py-16 text-center px-4">
      <Icon className="h-10 w-10 text-ink-muted mb-3" />
      <h3 className="text-base font-semibold text-ink-primary">{title}</h3>
      <p className="text-sm text-ink-muted mt-1 max-w-md">{text}</p>
    </div>
  );
}
