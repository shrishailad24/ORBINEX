'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Award,
  Compass,
  Flame,
  Gamepad2,
  Globe,
  Play,
  ShieldAlert,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import type {
  DisasterScenario,
  GeoGameCatalogEntry,
  GeoGameDifficulty,
  GeoGamePlayerStats,
  LeaderboardEntry,
} from '@/lib/geogames/types';
import { GeoDetectGame, type GeoDetectChallengeClient } from './GeoDetectGame';
import { GeoGuessGame, type GeoGuessChallengeClient } from './GeoGuessGame';
import { DisasterCommanderGame } from './DisasterCommanderGame';

type ActiveTab = 'hub' | 'geodetect' | 'geoguess' | 'disaster_commander' | 'progress';

interface DailyChallengeInfo {
  dateUtc: string;
  gameId: 'geodetect';
  siteId: string;
  title: string;
  bonusXp: number;
}

export default function GeoGamesModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<ActiveTab>('hub');
  const [difficultyFilter, setDifficultyFilter] = useState<'All' | GeoGameDifficulty>('All');
  const [playerId, setPlayerId] = useState('guest_explorer');
  const [displayNameInput, setDisplayNameInput] = useState('EO Explorer');
  const [player, setPlayer] = useState<GeoGamePlayerStats | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [storageMode, setStorageMode] = useState<string>('ISOLATED_LOCAL_STORE');

  const [catalog, setCatalog] = useState<GeoGameCatalogEntry[]>([]);
  const [dailyChallenge, setDailyChallenge] = useState<DailyChallengeInfo | null>(null);
  const [geoDetectList, setGeoDetectList] = useState<GeoDetectChallengeClient[]>([]);
  const [geoGuessList, setGeoGuessList] = useState<GeoGuessChallengeClient[]>([]);
  const [disasterList, setDisasterList] = useState<DisasterScenario[]>([]);
  const [countriesList, setCountriesList] = useState<string[]>([]);
  const [geoDetectInitialSite, setGeoDetectInitialSite] = useState<string | undefined>(undefined);
  const [toast, setToast] = useState<string | null>(null);

  const loadAll = useCallback(async (pid: string) => {
    try {
      const [catRes, plRes] = await Promise.all([
        fetch('/api/geogames/catalog', { cache: 'no-store' }),
        fetch(`/api/geogames/player?playerId=${encodeURIComponent(pid)}`, { cache: 'no-store' }),
      ]);
      const catJson = await catRes.json();
      const plJson = await plRes.json();
      if (catJson?.ok) {
        setCatalog(catJson.catalog || []);
        setDailyChallenge(catJson.dailyChallenge || null);
        setGeoDetectList(catJson.geoDetectChallenges || []);
        setGeoGuessList(catJson.geoGuessChallenges || []);
        setDisasterList(catJson.disasterScenarios || []);
        setCountriesList(catJson.countriesList || []);
      }
      if (plJson?.ok) {
        setPlayer(plJson.player);
        setDisplayNameInput(plJson.player.displayName);
        setLeaderboard(plJson.leaderboard || []);
        setStorageMode(plJson.storageMode || 'ISOLATED_LOCAL_STORE');
      }
    } catch {
      // ignore transient offline
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let pid = 'guest_explorer';
    if (typeof window !== 'undefined') {
      pid = window.localStorage.getItem('orbinex_geogames_pid') || `explorer_${Math.random().toString(36).slice(2, 8)}`;
      window.localStorage.setItem('orbinex_geogames_pid', pid);
      setPlayerId(pid);
    }
    loadAll(pid);
  }, [isOpen, loadAll]);

  if (!isOpen) return null;

  const handleSaveName = async () => {
    const res = await fetch('/api/geogames/player', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, displayName: displayNameInput }),
    });
    const d = await res.json();
    if (d?.ok) {
      setPlayer(d.player);
      setLeaderboard(d.leaderboard || []);
      setToast(`Player profile saved as ${d.player.displayName}.`);
    }
  };

  const handleScored = (data: Record<string, unknown>) => {
    if (data.player) setPlayer(data.player as GeoGamePlayerStats);
    if (Array.isArray(data.leaderboard)) setLeaderboard(data.leaderboard as LeaderboardEntry[]);
    const newAch = Array.isArray(data.newAchievements) ? (data.newAchievements as string[]) : [];
    const xp = Number(data.xpEarned || 0);
    setToast(newAch.length > 0 ? `+${xp} XP • Unlocked badge: ${newAch.join(', ')}!` : `+${xp} XP earned and recorded!`);
  };

  const filteredCatalog = catalog.filter(
    (g) => difficultyFilter === 'All' || g.difficultyModes.includes(difficultyFilter),
  );

  return (
    <div className="fixed inset-0 z-[520] bg-black/80 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 font-sans">
      <div className="w-full max-w-6xl max-h-[94vh] bg-[#070E1A] border border-cyan-500/40 rounded-xl shadow-[0_0_60px_rgba(0,229,255,0.2)] flex flex-col overflow-hidden text-xs">
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/10 bg-white/[0.02] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Gamepad2 className="w-5 h-5 text-[#00E5FF] shrink-0" />
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide">
                ORBINEX GeoGames — Geospatial Intelligence Challenge Center
              </h2>
              <p className="text-[11px] text-slate-400">
                Real Sentinel-2 Earth observation puzzles, global geolocation &amp; simulated crisis GIS routing
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {player && (
              <div className="px-2.5 py-1 rounded bg-cyan-950/40 border border-cyan-500/35 text-cyan-200 flex items-center gap-2">
                <span className="font-bold">Lvl {player.level}</span>
                <span>{player.xp} XP</span>
                <span className="text-amber-300 flex items-center gap-0.5"><Flame className="w-3 h-3" />{player.streakDays}d</span>
              </div>
            )}
            <span className="px-2 py-1 rounded bg-white/5 border border-white/10 text-[10px] text-slate-300">
              {storageMode === 'MONGODB_ATLAS' ? 'MongoDB Atlas' : 'Isolated Local Store'}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close GeoGames"
              className="p-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-300"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 py-2 border-b border-white/10 bg-black/30 flex flex-wrap items-center gap-1.5">
          {(
            [
              ['hub', 'GeoGames Hub'],
              ['geodetect', '1. GeoDetect'],
              ['geoguess', '2. GeoGuess AI'],
              ['disaster_commander', '3. Disaster Commander'],
              ['progress', 'Progress & Leaderboard'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => { setTab(id); setToast(null); }}
              className={`px-3 py-1.5 rounded text-[11px] font-semibold transition ${
                tab === id
                  ? 'bg-[#00E5FF] text-slate-950'
                  : 'bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {toast && (
            <div className="p-2.5 rounded-lg bg-emerald-950/35 border border-emerald-500/40 text-emerald-200 flex items-center justify-between">
              <span>{toast}</span>
              <button type="button" onClick={() => setToast(null)} className="text-emerald-300 text-[10px]">Dismiss</button>
            </div>
          )}

          {tab === 'hub' && (
            <div className="space-y-4">
              {/* Daily Challenge Banner + Player Name */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                {dailyChallenge && (
                  <div className="lg:col-span-8 p-4 rounded-xl bg-gradient-to-r from-cyan-950/60 to-slate-900/70 border border-cyan-500/35 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <span className="px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/40 text-[10px] font-bold text-cyan-200 uppercase">
                        Daily EO Challenge • {dailyChallenge.dateUtc} • +{dailyChallenge.bonusXp} Bonus XP
                      </span>
                      <h3 className="text-base font-bold text-white">{dailyChallenge.title}</h3>
                      <p className="text-[11px] text-slate-300">
                        Inspect before/after Copernicus Sentinel-2 tiles and submit your change polygon against GeoShiftNet.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setGeoDetectInitialSite(dailyChallenge.siteId);
                        setTab('geodetect');
                      }}
                      className="px-4 py-2 rounded-lg bg-[#00E5FF] hover:bg-[#33ecff] text-slate-950 font-bold text-xs flex items-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5" /> Play Daily Challenge
                    </button>
                  </div>
                )}

                <div className="lg:col-span-4 p-3 rounded-xl bg-white/[0.03] border border-white/10 space-y-2">
                  <div className="font-semibold text-white">Player Profile</div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={displayNameInput}
                      onChange={(e) => setDisplayNameInput(e.target.value)}
                      aria-label="Player Display Name"
                      className="flex-1 px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={handleSaveName}
                      className="px-3 py-1.5 rounded bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold"
                    >
                      Save
                    </button>
                  </div>
                  <div className="text-[10.5px] text-slate-400">
                    Badges: {player?.achievements.length || 0} • Games Played: {player?.gamesPlayed || 0}
                  </div>
                </div>
              </div>

              {/* Difficulty Filter & 7-Game Modular Catalog */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">7-Module GeoGames Architecture (Phases 1–4 Active)</h3>
                <div className="flex items-center gap-1">
                  {(['All', 'Beginner', 'Intermediate', 'Expert'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setDifficultyFilter(lvl)}
                      className={`px-2.5 py-1 rounded text-[10.5px] border ${
                        difficultyFilter === lvl
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 font-semibold'
                          : 'bg-white/5 border-white/10 text-slate-400'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredCatalog.map((g) => {
                  const isReady = g.status === 'IMPLEMENTED';
                  return (
                    <div
                      key={g.gameId}
                      className={`p-3.5 rounded-xl border flex flex-col justify-between gap-3 ${
                        isReady ? 'bg-white/[0.04] border-cyan-500/30' : 'bg-white/[0.015] border-white/10 opacity-80'
                      }`}
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold text-cyan-300 uppercase">{g.category}</span>
                          <span
                            className={`px-2 py-0.5 rounded text-[9.5px] font-bold border ${
                              isReady
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                : 'bg-slate-700/40 text-slate-300 border-white/10'
                            }`}
                          >
                            {isReady ? 'IMPLEMENTED' : 'PLANNED'}
                          </span>
                        </div>
                        <h4 className="text-sm font-bold text-white">{g.title}</h4>
                        <p className="text-[11px] text-slate-300 leading-relaxed">{g.description}</p>
                        <div className="text-[10px] text-slate-400">
                          Data: {g.datasetsUsed.join(' • ')}
                        </div>
                      </div>

                      {isReady ? (
                        <button
                          type="button"
                          onClick={() => setTab(g.gameId as ActiveTab)}
                          className="w-full py-1.5 rounded-lg bg-[#00E5FF] hover:bg-[#33ecff] text-slate-950 font-bold text-xs flex items-center justify-center gap-1"
                        >
                          <Play className="w-3.5 h-3.5" /> Launch {g.title.split('—')[0].trim()}
                        </button>
                      ) : (
                        <div className="w-full py-1.5 rounded-lg bg-white/5 border border-white/10 text-center text-slate-400 text-[10.5px]">
                          Modular Expansion Queued (Phases 5–8)
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'geodetect' && (
            <GeoDetectGame
              challenges={geoDetectList}
              playerId={playerId}
              displayName={displayNameInput}
              initialSiteId={geoDetectInitialSite}
              onScored={handleScored}
            />
          )}

          {tab === 'geoguess' && (
            <GeoGuessGame
              challenges={geoGuessList}
              countriesList={countriesList}
              playerId={playerId}
              displayName={displayNameInput}
              onScored={handleScored}
            />
          )}

          {tab === 'disaster_commander' && (
            <DisasterCommanderGame
              scenarios={disasterList}
              playerId={playerId}
              displayName={displayNameInput}
              onScored={handleScored}
            />
          )}

          {tab === 'progress' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-6 space-y-3">
                <div className="p-3 rounded-lg bg-white/[0.03] border border-white/10 space-y-2">
                  <div className="font-bold text-white flex items-center gap-1.5">
                    <Award className="w-4 h-4 text-amber-300" /> Achievements ({player?.achievements.length || 0})
                  </div>
                  {player && player.achievements.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {player.achievements.map((a) => (
                        <span key={a} className="px-2 py-1 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[10.5px] font-semibold">
                          {a}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-slate-400">Complete any GeoDetect, GeoGuess AI, or Disaster Commander mission to unlock badges.</div>
                  )}
                </div>

                <div className="p-3 rounded-lg bg-white/[0.03] border border-white/10 space-y-2">
                  <div className="font-bold text-white flex items-center gap-1.5">
                    <Compass className="w-4 h-4 text-cyan-400" /> Best Category Scores &amp; Recent Missions
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-[10.5px]">
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">GeoDetect</div>
                      <div className="font-bold text-white">{player?.categoryScores.geodetect || 0} / 1000</div>
                    </div>
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">GeoGuess AI</div>
                      <div className="font-bold text-white">{player?.categoryScores.geoguess || 0} / 5000</div>
                    </div>
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">Disaster Cmdr</div>
                      <div className="font-bold text-white">{player?.categoryScores.disaster_commander || 0} / 1000</div>
                    </div>
                  </div>
                  <div className="space-y-1 max-h-44 overflow-y-auto pt-1">
                    {(player?.recentHistory || []).map((h) => (
                      <div key={h.sessionId} className="flex items-center justify-between text-[10.5px] p-1.5 rounded bg-black/40 border border-white/5">
                        <span className="text-slate-200">{h.gameId} • {h.challengeId}</span>
                        <span className="font-mono text-cyan-300">{h.score}/{h.maxScore} (+{h.xpEarned} XP)</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="lg:col-span-6 p-3 rounded-lg bg-white/[0.03] border border-white/10 space-y-2">
                <div className="font-bold text-white flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-amber-300" /> Global GeoGames Leaderboard
                </div>
                <div className="space-y-1.5">
                  {leaderboard.map((row, i) => (
                    <div key={row.playerId} className="flex items-center justify-between p-2 rounded bg-black/50 border border-white/10 text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className="w-5 text-center font-bold text-cyan-300">#{i + 1}</span>
                        <span className="font-semibold text-white">{row.displayName}</span>
                        <span className="text-[10px] text-slate-400">Lvl {row.level} • {row.gamesPlayed} runs</span>
                      </div>
                      <span className="font-mono font-bold text-amber-200">{row.xp} XP</span>
                    </div>
                  ))}
                  {leaderboard.length === 0 && (
                    <div className="text-slate-400">No scores recorded yet. Play a challenge to top the board!</div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
