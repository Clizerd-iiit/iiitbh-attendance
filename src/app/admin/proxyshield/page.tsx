'use client';
import { useEffect, useState } from 'react';
import { Navbar } from '@/components/shared/Navbar';
import { useSession } from 'next-auth/react';

interface FlaggedStudent {
  id: string;
  name: string;
  email: string;
  roll_no: string;
  branch: string;
  section: string;
  warnings: number;
  is_suspended: boolean;
  suspended_at?: string | null;
  last_proxy_at?: string | null;
  last_seen_at?: string | null;
}

interface IncidentLog {
  id: string;
  user_id: string;
  action: string;
  table_name: string;
  record_id: string;
  new_value?: any;
  ip_address?: string;
  created_at: string;
}

interface JailedIpItem {
  ip: string;
  remainingSeconds: number;
  reason: string;
  violations: number;
}

interface FirewallConfig {
  bot_shield: boolean;
  rate_limiting: boolean;
  geo_mode: 'ALLOW_ALL' | 'BLOCK_HIGH_RISK' | 'INDIA_ONLY';
  ip_blacklist: string[];
  ip_whitelist: string[];
}

export default function ProxyShieldPage() {
  const { data: session } = useSession();
  const isSuperAdmin = session?.user?.role === 'superadmin';

  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'students' | 'firewall' | 'logs'>('students');
  const [stats, setStats] = useState({
    totalIncidents: 0,
    level1Count: 0,
    level2Count: 0,
    suspendedCount: 0,
    totalFlaggedStudents: 0,
    jailedIpsCount: 0,
    geoMode: 'BLOCK_HIGH_RISK',
  });
  const [students, setStudents] = useState<FlaggedStudent[]>([]);
  const [logs, setLogs] = useState<IncidentLog[]>([]);
  const [jailedIps, setJailedIps] = useState<JailedIpItem[]>([]);
  const [firewallConfig, setFirewallConfig] = useState<FirewallConfig>({
    bot_shield: true,
    rate_limiting: true,
    geo_mode: 'BLOCK_HIGH_RISK',
    ip_blacklist: [],
    ip_whitelist: [],
  });

  const [search, setSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [warningFilter, setWarningFilter] = useState('ALL');
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [newBlacklistIp, setNewBlacklistIp] = useState('');
  const [newWhitelistIp, setNewWhitelistIp] = useState('');
  const [savingFirewall, setSavingFirewall] = useState(false);

  const fetchData = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/admin/proxyshield');
      const data = await res.json();
      if (data.stats) setStats(data.stats);
      if (data.flaggedStudents) setStudents(data.flaggedStudents);
      if (data.logs) setLogs(data.logs);
      if (data.jailedIps) setJailedIps(data.jailedIps);
      if (data.firewallConfig) setFirewallConfig(data.firewallConfig);
    } catch (e) {
      console.error('Failed to load ProxyShield data:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleAction = async (action: 'reset_warnings' | 'unsuspend' | 'suspend', studentId: string, studentName: string) => {
    let confirmMsg = '';
    if (action === 'reset_warnings') confirmMsg = `Are you sure you want to reset all proxy warnings to 0 for ${studentName}?`;
    if (action === 'unsuspend') confirmMsg = `Unsuspend ${studentName} and restore their account access?`;
    if (action === 'suspend') confirmMsg = `Permanently suspend ${studentName}'s account for proxy fraud?`;

    if (!confirm(confirmMsg)) return;

    setActionLoading(studentId);
    try {
      const res = await fetch('/api/admin/proxyshield', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, studentId }),
      });
      const data = await res.json();
      if (res.ok) {
        alert(data.message || 'Action executed successfully');
        fetchData();
      } else {
        alert(data.error || 'Failed to execute action');
      }
    } catch {
      alert('Network error executing action');
    } finally {
      setActionLoading(null);
    }
  };

  const handleUnjail = async (ip: string) => {
    try {
      const res = await fetch('/api/admin/proxyshield', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unjail_ip', ip }),
      });
      const data = await res.json();
      if (res.ok) {
        alert(data.message || `IP ${ip} unjailed.`);
        fetchData();
      } else {
        alert(data.error || 'Failed to unjail IP');
      }
    } catch {
      alert('Network error unjailing IP');
    }
  };

  const saveFirewallSettings = async (updatedConfig: FirewallConfig) => {
    setSavingFirewall(true);
    try {
      const res = await fetch('/api/admin/proxyshield', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_firewall_config', config: updatedConfig }),
      });
      const data = await res.json();
      if (res.ok) {
        alert(data.message || 'Firewall configuration updated!');
        setFirewallConfig(updatedConfig);
        fetchData();
      } else {
        alert(data.error || 'Failed to update firewall');
      }
    } catch {
      alert('Network error updating firewall');
    } finally {
      setSavingFirewall(false);
    }
  };

  const addIpToBlacklist = () => {
    const ip = newBlacklistIp.trim();
    if (!ip) return;
    if (firewallConfig.ip_blacklist.includes(ip)) {
      alert('IP is already in blacklist');
      return;
    }
    const updated = {
      ...firewallConfig,
      ip_blacklist: [...firewallConfig.ip_blacklist, ip],
    };
    setNewBlacklistIp('');
    saveFirewallSettings(updated);
  };

  const removeIpFromBlacklist = (ip: string) => {
    const updated = {
      ...firewallConfig,
      ip_blacklist: firewallConfig.ip_blacklist.filter(x => x !== ip),
    };
    saveFirewallSettings(updated);
  };

  const addIpToWhitelist = () => {
    const ip = newWhitelistIp.trim();
    if (!ip) return;
    if (firewallConfig.ip_whitelist.includes(ip)) {
      alert('IP is already in whitelist');
      return;
    }
    const updated = {
      ...firewallConfig,
      ip_whitelist: [...firewallConfig.ip_whitelist, ip],
    };
    setNewWhitelistIp('');
    saveFirewallSettings(updated);
  };

  const removeIpFromWhitelist = (ip: string) => {
    const updated = {
      ...firewallConfig,
      ip_whitelist: firewallConfig.ip_whitelist.filter(x => x !== ip),
    };
    saveFirewallSettings(updated);
  };

  const filteredStudents = students.filter(s => {
    const q = search.toLowerCase().trim();
    const matchesSearch = !q ||
      s.name.toLowerCase().includes(q) ||
      s.roll_no.toLowerCase().includes(q) ||
      s.email.toLowerCase().includes(q);

    const matchesBranch = branchFilter === 'ALL' || s.branch.toUpperCase() === branchFilter.toUpperCase();

    let matchesWarning = true;
    if (warningFilter === '1') matchesWarning = s.warnings === 1 && !s.is_suspended;
    if (warningFilter === '2') matchesWarning = s.warnings === 2 && !s.is_suspended;
    if (warningFilter === '3') matchesWarning = s.is_suspended || s.warnings >= 3;

    return matchesSearch && matchesBranch && matchesWarning;
  });

  return (
    <div className="min-h-screen bg-gray-50 md:pl-64 pt-14 md:pt-0">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 py-8">
        {/* Header Bar */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-3xl p-6 sm:p-8 text-white shadow-xl mb-8 border border-indigo-800/40 relative overflow-hidden">
          <div className="absolute right-0 top-0 bottom-0 w-96 bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-indigo-500/10 via-transparent to-transparent pointer-events-none" />

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
            <div>
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <span className="bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 text-[11px] font-black uppercase tracking-wider px-3 py-1 rounded-full flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  Active Threat Defense
                </span>
                <span className="bg-emerald-500/10 text-emerald-300 border border-emerald-400/30 text-[11px] font-bold px-2.5 py-0.5 rounded-full">
                  🛡️ Bot &amp; DDoS Shield Active
                </span>
                <span className="text-xs text-slate-400">
                  Geo-Mode: <span className="text-indigo-300 font-mono font-bold">{firewallConfig.geo_mode}</span>
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-3">
                🛡️ ProxyShield &amp; Security Center
              </h1>
              <p className="text-sm text-slate-300 mt-1 max-w-2xl">
                Multi-layer enterprise perimeter defense: Bad bot blocking, Brute-Force lockout, DDoS token-bucket rate limiting, and Geo-Defense.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={fetchData}
                disabled={loading}
                className="bg-white/10 hover:bg-white/20 active:scale-95 text-white px-4 py-2 rounded-xl text-sm font-semibold transition border border-white/10 flex items-center gap-2"
              >
                <span>🔄</span> Refresh Security
              </button>
            </div>
          </div>

          {/* Metric Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-8 pt-6 border-t border-indigo-900/50">
            <div className="bg-white/5 rounded-2xl p-4 border border-white/5">
              <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Device Proxy Flagged</p>
              <p className="text-2xl sm:text-3xl font-black text-white mt-1">{stats.totalIncidents}</p>
              <p className="text-[11px] text-indigo-300 mt-1">Multi-account attempts</p>
            </div>

            <div className="bg-amber-500/10 rounded-2xl p-4 border border-amber-500/20">
              <p className="text-xs font-bold text-amber-300 uppercase tracking-wider">Warning 1-2 Strikes</p>
              <p className="text-2xl sm:text-3xl font-black text-amber-400 mt-1">{stats.level1Count + stats.level2Count}</p>
              <p className="text-[11px] text-amber-200/70 mt-1">Students under watch</p>
            </div>

            <div className="bg-rose-500/10 rounded-2xl p-4 border border-rose-500/20">
              <p className="text-xs font-bold text-rose-300 uppercase tracking-wider">Suspended Students</p>
              <p className="text-2xl sm:text-3xl font-black text-rose-400 mt-1">{stats.suspendedCount}</p>
              <p className="text-[11px] text-rose-200/70 mt-1">3/3 strikes reached</p>
            </div>

            <div className="bg-purple-500/10 rounded-2xl p-4 border border-purple-500/20">
              <p className="text-xs font-bold text-purple-300 uppercase tracking-wider">Jailed Threat IPs</p>
              <p className="text-2xl sm:text-3xl font-black text-purple-400 mt-1">{jailedIps.length}</p>
              <p className="text-[11px] text-purple-200/70 mt-1">Temporary lockouts</p>
            </div>
          </div>
        </div>

        {/* Tab Selector */}
        <div className="flex border-b border-gray-200 mb-6 gap-6">
          <button
            onClick={() => setActiveTab('students')}
            className={`pb-3 font-bold text-sm transition relative ${activeTab === 'students' ? 'text-indigo-600 border-b-2 border-indigo-600' : 'text-gray-500 hover:text-gray-800'}`}
          >
            👥 Flagged Students ({filteredStudents.length})
          </button>
          <button
            onClick={() => setActiveTab('firewall')}
            className={`pb-3 font-bold text-sm transition relative ${activeTab === 'firewall' ? 'text-indigo-600 border-b-2 border-indigo-600' : 'text-gray-500 hover:text-gray-800'}`}
          >
            🛡️ Firewall &amp; DDoS Defense ({jailedIps.length} jailed)
          </button>
          <button
            onClick={() => setActiveTab('logs')}
            className={`pb-3 font-bold text-sm transition relative ${activeTab === 'logs' ? 'text-indigo-600 border-b-2 border-indigo-600' : 'text-gray-500 hover:text-gray-800'}`}
          >
            📜 Security Audit Logs ({logs.length})
          </button>
        </div>

        {/* ── TAB 1: Flagged Students ── */}
        {activeTab === 'students' && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            {/* Filters Bar */}
            <div className="p-4 border-b border-gray-100 flex flex-col md:flex-row gap-3 items-center justify-between bg-gray-50/50">
              <div className="relative w-full md:w-80">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">🔍</span>
                <input
                  type="text"
                  placeholder="Search student, roll no, email..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 bg-white border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex items-center gap-3 w-full md:w-auto">
                <select
                  value={branchFilter}
                  onChange={e => setBranchFilter(e.target.value)}
                  className="px-3 py-2 bg-white border border-gray-200 rounded-xl text-sm font-medium text-gray-700"
                >
                  <option value="ALL">All Branches</option>
                  <option value="CSE">CSE</option>
                  <option value="ECE">ECE</option>
                  <option value="MEA">MEA</option>
                  <option value="DSA">DSA</option>
                </select>

                <select
                  value={warningFilter}
                  onChange={e => setWarningFilter(e.target.value)}
                  className="px-3 py-2 bg-white border border-gray-200 rounded-xl text-sm font-medium text-gray-700"
                >
                  <option value="ALL">All Warning Levels</option>
                  <option value="1">Warning 1 of 3</option>
                  <option value="2">Warning 2 of 3</option>
                  <option value="3">Suspended (3 of 3)</option>
                </select>
              </div>
            </div>

            {/* Students Table */}
            {loading ? (
              <div className="p-12 text-center text-gray-400">Loading ProxyShield records...</div>
            ) : filteredStudents.length === 0 ? (
              <div className="p-12 text-center">
                <div className="text-4xl mb-2">🎉</div>
                <h3 className="font-bold text-gray-800 text-lg">No Flagged Students Found</h3>
                <p className="text-sm text-gray-500 mt-1">All students are in full compliance with no active proxy warnings.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-gray-50 text-gray-600 font-bold uppercase text-[11px] tracking-wider border-b">
                    <tr>
                      <th className="px-5 py-3">Student</th>
                      <th className="px-4 py-3">Roll No</th>
                      <th className="px-4 py-3">Branch</th>
                      <th className="px-4 py-3">Strikes / Status</th>
                      <th className="px-4 py-3">Last Incident</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredStudents.map(student => {
                      const isSuspended = student.is_suspended || student.warnings >= 3;
                      return (
                        <tr key={student.id} className="hover:bg-gray-50/80 transition">
                          <td className="px-5 py-4">
                            <p className="font-bold text-gray-900">{student.name}</p>
                            <p className="text-xs text-gray-500">{student.email}</p>
                          </td>
                          <td className="px-4 py-4 font-mono font-medium text-gray-700">
                            {student.roll_no}
                          </td>
                          <td className="px-4 py-4">
                            <span className="px-2.5 py-1 bg-gray-100 rounded-lg text-xs font-semibold text-gray-700">
                              {student.branch} - {student.section}
                            </span>
                          </td>
                          <td className="px-4 py-4">
                            {isSuspended ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-rose-100 text-rose-800 rounded-full text-xs font-bold border border-rose-200">
                                <span className="w-2 h-2 rounded-full bg-rose-600" />
                                Suspended (3/3)
                              </span>
                            ) : student.warnings === 2 ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-orange-100 text-orange-800 rounded-full text-xs font-bold border border-orange-200">
                                <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
                                Strike 2 of 3 (Danger)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-100 text-amber-800 rounded-full text-xs font-bold border border-amber-200">
                                <span className="w-2 h-2 rounded-full bg-amber-500" />
                                Strike 1 of 3 (Warning)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-4 text-xs text-gray-500">
                            {student.last_proxy_at
                              ? new Date(student.last_proxy_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })
                              : 'Recent'}
                          </td>
                          <td className="px-5 py-4 text-right space-x-2">
                            {isSuspended ? (
                              <button
                                onClick={() => handleAction('unsuspend', student.id, student.name)}
                                disabled={actionLoading === student.id}
                                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition shadow-sm"
                              >
                                {actionLoading === student.id ? 'Processing...' : '🔓 Unsuspend'}
                              </button>
                            ) : (
                              <>
                                <button
                                  onClick={() => handleAction('reset_warnings', student.id, student.name)}
                                  disabled={actionLoading === student.id}
                                  className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-xs font-bold transition"
                                  title="Reset warning counter to 0"
                                >
                                  {actionLoading === student.id ? '...' : '🔄 Reset'}
                                </button>
                                <button
                                  onClick={() => handleAction('suspend', student.id, student.name)}
                                  disabled={actionLoading === student.id}
                                  className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-bold transition"
                                  title="Manually suspend this student immediately"
                                >
                                  ⛔ Suspend
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── TAB 2: Firewall, Bad Bot, DDoS & Geo Defense ── */}
        {activeTab === 'firewall' && (
          <div className="space-y-6">
            {/* Defensive Architecture Overview */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center text-xl">
                    🤖
                  </div>
                  <div>
                    <h3 className="font-bold text-gray-900 text-sm">Bad Bot &amp; Scraper Shield</h3>
                    <span className="text-[11px] font-bold text-emerald-600 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                      ACTIVE · Hardware Edge
                    </span>
                  </div>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Automatically blocks 25+ vulnerability scanners (SQLmap, Nikto, Dirbuster, Nuclei) and headless scripted HTTP clients (Python-requests, cURL, Scrapy) on portal routes.
                </p>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center text-xl">
                    ⚡
                  </div>
                  <div>
                    <h3 className="font-bold text-gray-900 text-sm">DDoS &amp; Rate Limiter</h3>
                    <span className="text-[11px] font-bold text-emerald-600 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                      ACTIVE · Multi-Tiered Token
                    </span>
                  </div>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Strict limits on critical APIs: Max 15/min on attendance mark, 20/min on auth, and 15/min on face biometric updates. Exceeding triggers a 10-minute temporary IP Jail.
                </p>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center text-xl">
                    🌍
                  </div>
                  <div>
                    <h3 className="font-bold text-gray-900 text-sm">Geo-Defense Perimeter</h3>
                    <span className="text-[11px] font-bold text-indigo-600 flex items-center gap-1">
                      MODE: {firewallConfig.geo_mode}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Enforces geographic isolation. Blocks incoming HTTP requests from known botnet/exploit hubs (Russia, China, North Korea, Iran) or locks access strictly to India.
                </p>
              </div>
            </div>

            {/* Geo-Defense Configuration Control */}
            <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
              <h3 className="text-base font-bold text-gray-900 flex items-center gap-2 mb-2">
                <span>🌍</span> Geo-Fencing &amp; Geographic Security Mode
              </h3>
              <p className="text-xs text-gray-500 mb-5">
                Select the international access policy for your IIIT Bhagalpur portal:
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
                <div
                  onClick={() => saveFirewallSettings({ ...firewallConfig, geo_mode: 'BLOCK_HIGH_RISK' })}
                  className={`p-4 rounded-xl border-2 cursor-pointer transition ${
                    firewallConfig.geo_mode === 'BLOCK_HIGH_RISK'
                      ? 'border-indigo-600 bg-indigo-50/50'
                      : 'border-gray-200 hover:border-gray-300'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-bold text-sm text-gray-900">🛡️ Block High-Risk (Recommended)</span>
                    {firewallConfig.geo_mode === 'BLOCK_HIGH_RISK' && <span className="text-indigo-600 font-bold">✓ Active</span>}
                  </div>
                  <p className="text-xs text-gray-600">
                    Blocks known scanner &amp; botnet countries (RU, CN, KP, IR, BY). Allows genuine students, teachers, and faculty traveling internationally.
                  </p>
                </div>

                <div
                  onClick={() => saveFirewallSettings({ ...firewallConfig, geo_mode: 'INDIA_ONLY' })}
                  className={`p-4 rounded-xl border-2 cursor-pointer transition ${
                    firewallConfig.geo_mode === 'INDIA_ONLY'
                      ? 'border-indigo-600 bg-indigo-50/50'
                      : 'border-gray-200 hover:border-gray-300'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-bold text-sm text-gray-900">🇮🇳 India-Only Strict Lock</span>
                    {firewallConfig.geo_mode === 'INDIA_ONLY' && <span className="text-indigo-600 font-bold">✓ Active</span>}
                  </div>
                  <p className="text-xs text-gray-600">
                    Zero international traffic. Strictly allows connections originating from India (`IN`). Maximum protection against all foreign attacks.
                  </p>
                </div>

                <div
                  onClick={() => saveFirewallSettings({ ...firewallConfig, geo_mode: 'ALLOW_ALL' })}
                  className={`p-4 rounded-xl border-2 cursor-pointer transition ${
                    firewallConfig.geo_mode === 'ALLOW_ALL'
                      ? 'border-indigo-600 bg-indigo-50/50'
                      : 'border-gray-200 hover:border-gray-300'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-bold text-sm text-gray-900">🌐 Allow All Countries</span>
                    {firewallConfig.geo_mode === 'ALLOW_ALL' && <span className="text-indigo-600 font-bold">✓ Active</span>}
                  </div>
                  <p className="text-xs text-gray-600">
                    Disables geographic filtering. Standard rate limiting, bot protection, and exploit probe blockers remain fully active.
                  </p>
                </div>
              </div>
            </div>

            {/* Currently Jailed Threat IPs */}
            <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                    <span>⛓️</span> Active IP Jails (Anti-DDoS / Anti-Brute-Force)
                  </h3>
                  <p className="text-xs text-gray-500">
                    IP addresses temporarily or permanently restricted due to rate limit violations or probe attempts.
                  </p>
                </div>
                <span className="text-xs font-mono font-bold px-2.5 py-1 bg-purple-100 text-purple-800 rounded-lg">
                  {jailedIps.length} active
                </span>
              </div>

              {jailedIps.length === 0 ? (
                <div className="p-8 text-center bg-gray-50 rounded-xl border border-gray-100">
                  <span className="text-3xl">🕊️</span>
                  <p className="text-sm font-bold text-gray-800 mt-2">Zero Malicious IPs Currently Jailed</p>
                  <p className="text-xs text-gray-500 mt-0.5">Traffic rate is clean and within normal operational thresholds.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-gray-50 text-gray-600 font-bold uppercase text-[11px] tracking-wider border-b">
                      <tr>
                        <th className="px-4 py-3">Restricted IP Address</th>
                        <th className="px-4 py-3">Reason</th>
                        <th className="px-4 py-3">Time Remaining</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {jailedIps.map(item => (
                        <tr key={item.ip} className="hover:bg-gray-50/80 transition">
                          <td className="px-4 py-3 font-mono font-bold text-rose-600">{item.ip}</td>
                          <td className="px-4 py-3 text-xs text-gray-700">{item.reason}</td>
                          <td className="px-4 py-3 text-xs font-mono text-gray-500">
                            {item.remainingSeconds > 80000 ? 'Permanent' : `${item.remainingSeconds}s remaining`}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={() => handleUnjail(item.ip)}
                              className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg text-xs font-bold transition"
                            >
                              🔓 Unjail IP
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Custom IP Blacklist & Whitelist Management */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Blacklist */}
              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <h4 className="font-bold text-sm text-gray-900 mb-1 flex items-center gap-1.5">
                  <span className="text-rose-600">⛔</span> Custom IP Blacklist
                </h4>
                <p className="text-xs text-gray-500 mb-3">Permanently blocks any traffic from these IPs:</p>

                <div className="flex gap-2 mb-3">
                  <input
                    type="text"
                    placeholder="e.g. 185.220.101.5"
                    value={newBlacklistIp}
                    onChange={e => setNewBlacklistIp(e.target.value)}
                    className="flex-1 px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                  <button
                    onClick={addIpToBlacklist}
                    disabled={savingFirewall}
                    className="px-3 py-1.5 bg-rose-600 text-white rounded-lg text-xs font-bold hover:bg-rose-700 transition"
                  >
                    Block IP
                  </button>
                </div>

                <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto">
                  {firewallConfig.ip_blacklist.length === 0 ? (
                    <span className="text-xs text-gray-400 italic">No custom blocked IPs</span>
                  ) : (
                    firewallConfig.ip_blacklist.map(ip => (
                      <span key={ip} className="px-2 py-1 bg-rose-50 text-rose-700 border border-rose-200 rounded-md text-xs font-mono flex items-center gap-1.5">
                        {ip}
                        <button onClick={() => removeIpFromBlacklist(ip)} className="hover:text-rose-900 font-bold">&times;</button>
                      </span>
                    ))
                  )}
                </div>
              </div>

              {/* Whitelist */}
              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <h4 className="font-bold text-sm text-gray-900 mb-1 flex items-center gap-1.5">
                  <span className="text-emerald-600">✅</span> Trusted IP Whitelist
                </h4>
                <p className="text-xs text-gray-500 mb-3">Bypasses rate limiting and Geo restrictions:</p>

                <div className="flex gap-2 mb-3">
                  <input
                    type="text"
                    placeholder="e.g. 14.139.197.82"
                    value={newWhitelistIp}
                    onChange={e => setNewWhitelistIp(e.target.value)}
                    className="flex-1 px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    onClick={addIpToWhitelist}
                    disabled={savingFirewall}
                    className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 transition"
                  >
                    Whitelist IP
                  </button>
                </div>

                <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto">
                  {firewallConfig.ip_whitelist.length === 0 ? (
                    <span className="text-xs text-gray-400 italic">No custom whitelisted IPs</span>
                  ) : (
                    firewallConfig.ip_whitelist.map(ip => (
                      <span key={ip} className="px-2 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-md text-xs font-mono flex items-center gap-1.5">
                        {ip}
                        <button onClick={() => removeIpFromWhitelist(ip)} className="hover:text-emerald-900 font-bold">&times;</button>
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── TAB 3: Security Logs ── */}
        {activeTab === 'logs' && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="p-4 border-b bg-gray-50 flex items-center justify-between">
              <h3 className="font-bold text-gray-800 text-sm">Security Audit Trail (Last 100 Threat &amp; Proxy Detections)</h3>
              <span className="text-xs text-gray-500 font-mono">Real-time Stream</span>
            </div>

            {loading ? (
              <div className="p-12 text-center text-gray-400">Loading audit trail...</div>
            ) : logs.length === 0 ? (
              <div className="p-12 text-center text-gray-500 text-sm">No security logs recorded yet.</div>
            ) : (
              <div className="divide-y divide-gray-100">
                {logs.map(log => {
                  const val = log.new_value || {};
                  const isSuspension = log.action === 'STUDENT_SUSPENDED_PROXY_FRAUD';
                  const isFirewall = log.action.startsWith('ADMIN_') || log.action.startsWith('SECURITY_');
                  return (
                    <div key={log.id} className="p-4 hover:bg-gray-50 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            isSuspension
                              ? 'bg-rose-100 text-rose-800 border border-rose-200'
                              : isFirewall
                              ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                              : 'bg-amber-100 text-amber-800'
                          }`}>
                            {isSuspension
                              ? '🚨 ACCOUNT SUSPENDED'
                              : isFirewall
                              ? `🛡️ ${log.action}`
                              : '⚠️ PROXY FLAGGED'}
                          </span>
                          <span className="font-bold text-gray-900">{val.studentName || val.unjailedIp || 'Security Action'}</span>
                          {val.rollNo && <span className="font-mono text-xs text-gray-500">({val.rollNo})</span>}
                          {val.branch && <span className="text-xs text-purple-700 bg-purple-50 px-2 py-0.2 rounded font-semibold">{val.branch}</span>}
                        </div>
                        <p className="text-xs text-gray-600 mt-1">
                          {val.reason || (val.deviceToken ? `Device ID: ${String(val.deviceToken).slice(0, 30)}...` : JSON.stringify(val))}
                        </p>
                      </div>

                      <div className="text-right text-xs text-gray-500">
                        <p className="font-mono">{log.ip_address || 'IP N/A'}</p>
                        <p className="text-[11px] text-gray-400 mt-0.5">
                          {new Date(log.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'medium' })}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
