import { useState } from 'react';
import { Wallet, RotateCw } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { soundEngine } from '../lib/audio.ts';
import type { GameCatalogItem, UserProfile } from '../types.ts';

interface CasinoGamesHubProps {
  games: GameCatalogItem[];
  initialSlug?: string;
  user: UserProfile | null;
  guestDemoBalance: number;
  onGuestBalanceChange: (delta: number) => void;
  onRefreshUser: () => Promise<void>;
}

const SLOT_SYMBOLS = ['✈', '7', '★', '◆', '⚡', '✦'];
const WHEEL_SECTORS = [0, 1.5, 0, 2, 0.5, 5, 0, 1.5, 3, 0, 2, 10];
const RED_NUMS = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);

type Card = { rank: string; suit: string; val: number };
const RANKS = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
const SUITS = ['♠','♥','♦','♣'];

function makeDeck(): Card[] {
  const d: Card[] = [];
  for (const s of SUITS) {
    for (let i = 0; i < RANKS.length; i++) {
      const r = RANKS[i];
      const val = r === 'A' ? 11 : ['K','Q','J'].includes(r) ? 10 : Number(r);
      d.push({ rank: r, suit: s, val });
    }
  }
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function handTotal(cards: Card[]): number {
  let total = cards.reduce((s, c) => s + c.val, 0);
  let aces = cards.filter((c) => c.rank === 'A').length;
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

export default function CasinoGamesHub({
  games,
  initialSlug,
  user,
  guestDemoBalance,
  onGuestBalanceChange,
  onRefreshUser,
}: CasinoGamesHubProps) {
  const casinoList = games.filter((g) => g.category === 'CASINO');
  const [selectedSlug, setSelectedSlug] = useState(
    initialSlug && casinoList.some((g) => g.slug === initialSlug)
      ? initialSlug
      : casinoList[0]?.slug || 'aviator-slots',
  );
  const [stake, setStake] = useState(100);
  const [resultText, setResultText] = useState<string>('Select a table and play with Free Demo Credits.');
  const [busy, setBusy] = useState(false);

  // Slots state
  const [reels, setReels] = useState<string[]>(['✈', '7', '★', '◆', '✈']);

  // Roulette state
  const [rouletteBet, setRouletteBet] = useState<'RED' | 'BLACK' | 'EVEN' | 'ODD' | 'ZERO'>('RED');
  const [rouletteResult, setRouletteResult] = useState<number | null>(null);

  // Blackjack state
  const [bjDeck, setBjDeck] = useState<Card[]>([]);
  const [playerHand, setPlayerHand] = useState<Card[]>([]);
  const [dealerHand, setDealerHand] = useState<Card[]>([]);
  const [bjActive, setBjActive] = useState(false);

  // Video Poker state
  const [pokerHand, setPokerHand] = useState<Card[]>([]);
  const [pokerHeld, setPokerHeld] = useState<boolean[]>([false, false, false, false, false]);
  const [pokerPhase, setPokerPhase] = useState<'DEAL' | 'DRAW'>('DEAL');
  const [pokerDeck, setPokerDeck] = useState<Card[]>([]);

  // Wheel state
  const [wheelAngle, setWheelAngle] = useState(0);

  // Radar Mines state
  const [minesBoard, setMinesBoard] = useState<('HIDDEN' | 'SAFE' | 'MINE')[]>(Array(25).fill('HIDDEN'));
  const [mineIndices, setMineIndices] = useState<Set<number>>(new Set());
  const [minesActive, setMinesActive] = useState(false);
  const [safeClicks, setSafeClicks] = useState(0);

  const activeBalance = user ? user.demoBalance : guestDemoBalance;

  const settleCasino = async (slug: string, mult: number, customStake = stake) => {
    try {
      const res = await authFetch('/api/games/settle', {
        method: 'POST',
        body: JSON.stringify({
          gameSlug: slug,
          stake: customStake,
          payoutMultiplier: mult,
          accountType: 'DEMO',
        }),
      });
      if (res.ok) {
        if (!user) {
          onGuestBalanceChange(mult > 0 ? customStake * mult - customStake : -customStake);
        } else {
          await onRefreshUser();
        }
      }
    } catch {
      // Quiet fallback
    }
  };

  // 1. SLOTS
  const spinSlots = async () => {
    if (busy || stake > activeBalance) return;
    setBusy(true);
    soundEngine.playClick();
    setTimeout(async () => {
      const next = Array.from({ length: 5 }, () => SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)]);
      setReels(next);
      const counts: Record<string, number> = {};
      next.forEach((s) => (counts[s] = (counts[s] || 0) + 1));
      const maxMatch = Math.max(...Object.values(counts));
      const mult = maxMatch === 5 ? 25 : maxMatch === 4 ? 8 : maxMatch === 3 ? 2.5 : 0;
      if (mult > 0) {
        soundEngine.playCashout();
        setResultText(`${maxMatch}-of-a-kind! Won KSh ${(stake * mult).toLocaleString()} (${mult}x).`);
      } else {
        setResultText('No matching payline. Spin again.');
      }
      await settleCasino('aviator-slots', mult);
      setBusy(false);
    }, 380);
  };

  // 2. ROULETTE
  const spinRoulette = async () => {
    if (busy || stake > activeBalance) return;
    setBusy(true);
    soundEngine.playClick();
    setTimeout(async () => {
      const num = Math.floor(Math.random() * 37);
      setRouletteResult(num);
      const isRed = RED_NUMS.has(num);
      let mult = 0;
      if (rouletteBet === 'ZERO' && num === 0) mult = 36;
      else if (rouletteBet === 'RED' && isRed) mult = 2;
      else if (rouletteBet === 'BLACK' && num !== 0 && !isRed) mult = 2;
      else if (rouletteBet === 'EVEN' && num !== 0 && num % 2 === 0) mult = 2;
      else if (rouletteBet === 'ODD' && num % 2 === 1) mult = 2;

      const colorLabel = num === 0 ? 'Green 0' : isRed ? `Red ${num}` : `Black ${num}`;
      if (mult > 0) {
        soundEngine.playCashout();
        setResultText(`Ball landed on ${colorLabel} — Won KSh ${(stake * mult).toLocaleString()} (${mult}x)!`);
      } else {
        setResultText(`Ball landed on ${colorLabel}. House wins.`);
      }
      await settleCasino('obsidian-roulette', mult);
      setBusy(false);
    }, 450);
  };

  // 3. BLACKJACK
  const startBlackjack = () => {
    if (stake > activeBalance) return;
    soundEngine.playClick();
    const deck = makeDeck();
    const p = [deck.pop()!, deck.pop()!];
    const d = [deck.pop()!, deck.pop()!];
    setBjDeck(deck);
    setPlayerHand(p);
    setDealerHand(d);
    setBjActive(true);
    setResultText(`Your hand: ${handTotal(p)} · Dealer shows ${d[0].rank}${d[0].suit}`);
  };

  const bjHit = async () => {
    if (!bjActive) return;
    const deck = [...bjDeck];
    const nextP = [...playerHand, deck.pop()!];
    setBjDeck(deck);
    setPlayerHand(nextP);
    const total = handTotal(nextP);
    if (total > 21) {
      setBjActive(false);
      soundEngine.playCrash();
      setResultText(`Bust at ${total}! Dealer wins.`);
      await settleCasino('flight-blackjack', 0);
    } else {
      setResultText(`Your hand: ${total}`);
    }
  };

  const bjStand = async () => {
    if (!bjActive) return;
    const deck = [...bjDeck];
    const d = [...dealerHand];
    while (handTotal(d) < 17 && deck.length > 0) {
      d.push(deck.pop()!);
    }
    setDealerHand(d);
    setBjActive(false);
    const pTot = handTotal(playerHand);
    const dTot = handTotal(d);
    let mult = 0;
    if (dTot > 21 || pTot > dTot) {
      mult = pTot === 21 && playerHand.length === 2 ? 2.5 : 2;
      soundEngine.playCashout();
      setResultText(`You win ${pTot} vs Dealer ${dTot}! Payout KSh ${(stake * mult).toLocaleString()}.`);
    } else if (pTot === dTot) {
      mult = 1;
      setResultText(`Push at ${pTot}. Stake returned.`);
    } else {
      soundEngine.playCrash();
      setResultText(`Dealer wins ${dTot} vs your ${pTot}.`);
    }
    await settleCasino('flight-blackjack', mult);
  };

  // 4. VIDEO POKER
  const dealOrDrawPoker = async () => {
    if (pokerPhase === 'DEAL') {
      if (stake > activeBalance) return;
      soundEngine.playClick();
      const deck = makeDeck();
      const hand = [deck.pop()!, deck.pop()!, deck.pop()!, deck.pop()!, deck.pop()!];
      setPokerDeck(deck);
      setPokerHand(hand);
      setPokerHeld([false, false, false, false, false]);
      setPokerPhase('DRAW');
      setResultText('Tap cards to HOLD, then click Draw.');
    } else {
      const deck = [...pokerDeck];
      const finalHand = pokerHand.map((c, idx) => (pokerHeld[idx] ? c : deck.pop()!));
      setPokerHand(finalHand);
      setPokerPhase('DEAL');

      const rankCounts: Record<string, number> = {};
      finalHand.forEach((c) => (rankCounts[c.rank] = (rankCounts[c.rank] || 0) + 1));
      const vals = Object.values(rankCounts).sort((a, b) => b - a);
      const isFlush = finalHand.every((c) => c.suit === finalHand[0].suit);
      const highPair = Object.entries(rankCounts).some(
        ([r, cnt]) => cnt === 2 && ['J', 'Q', 'K', 'A'].includes(r),
      );

      let mult = 0;
      let label = 'No qualifying hand';
      if (vals[0] === 4) { mult = 25; label = 'Four of a Kind'; }
      else if (vals[0] === 3 && vals[1] === 2) { mult = 9; label = 'Full House'; }
      else if (isFlush) { mult = 6; label = 'Flush'; }
      else if (vals[0] === 3) { mult = 3; label = 'Three of a Kind'; }
      else if (vals[0] === 2 && vals[1] === 2) { mult = 2; label = 'Two Pair'; }
      else if (highPair) { mult = 1; label = 'Jacks or Better'; }

      if (mult > 0) {
        soundEngine.playCashout();
        setResultText(`${label}! Won KSh ${(stake * mult).toLocaleString()} (${mult}x).`);
      } else {
        setResultText('No qualifying pair. Deal again.');
      }
      await settleCasino('cyber-poker', mult);
    }
  };

  // 5. WHEEL OF FORTUNE
  const spinWheel = async () => {
    if (busy || stake > activeBalance) return;
    setBusy(true);
    soundEngine.playTakeoff();
    const idx = Math.floor(Math.random() * WHEEL_SECTORS.length);
    const sectorMult = WHEEL_SECTORS[idx];
    const nextAngle = wheelAngle + 1080 + idx * (360 / WHEEL_SECTORS.length);
    setWheelAngle(nextAngle);
    setTimeout(async () => {
      if (sectorMult > 0) {
        soundEngine.playCashout();
        setResultText(`Wheel landed on ${sectorMult}x — Won KSh ${(stake * sectorMult).toLocaleString()}!`);
      } else {
        soundEngine.playCrash();
        setResultText('Wheel landed on 0x sector.');
      }
      await settleCasino('sky-wheel', sectorMult);
      setBusy(false);
    }, 1100);
  };

  // 6. RADAR MINES ARCADE
  const startMines = () => {
    if (stake > activeBalance) return;
    soundEngine.playClick();
    const mines = new Set<number>();
    while (mines.size < 4) {
      mines.add(Math.floor(Math.random() * 25));
    }
    setMineIndices(mines);
    setMinesBoard(Array(25).fill('HIDDEN'));
    setSafeClicks(0);
    setMinesActive(true);
    setResultText('Clear safe airspace cells. 4 storm cells hidden.');
  };

  const clickMineCell = async (idx: number) => {
    if (!minesActive || minesBoard[idx] !== 'HIDDEN') return;
    const next = [...minesBoard];
    if (mineIndices.has(idx)) {
      mineIndices.forEach((m) => (next[m] = 'MINE'));
      setMinesBoard(next);
      setMinesActive(false);
      soundEngine.playCrash();
      setResultText('Hit a storm cell! Round lost.');
      await settleCasino('radar-mines', 0);
    } else {
      next[idx] = 'SAFE';
      const cleared = safeClicks + 1;
      setMinesBoard(next);
      setSafeClicks(cleared);
      soundEngine.playClick();
      const curMult = Number((1 + cleared * 0.28).toFixed(2));
      setResultText(`Cleared ${cleared} cells · Current multiplier ${curMult}x — Cash out anytime!`);
    }
  };

  const cashoutMines = async () => {
    if (!minesActive || safeClicks === 0) return;
    const curMult = Number((1 + safeClicks * 0.28).toFixed(2));
    setMinesActive(false);
    soundEngine.playCashout();
    setResultText(`Radar Mines Cashout @ ${curMult}x — Won KSh ${(stake * curMult).toLocaleString()}!`);
    await settleCasino('radar-mines', curMult);
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display font-bold text-3xl text-white">Casino Entertainment Lounge</h1>
            <p className="text-sm text-[#9299A6] mt-1">
              Free-to-play demonstration suite · Slots, European Roulette, Blackjack, Video Poker, Wheel of Fortune, and Radar Mines.
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono font-bold tabular-nums text-sm">
            <Wallet className="w-4 h-4 text-[#9299A6]" />
            <span>Demo Credits: KSh {activeBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
          </div>
        </div>

        {/* 6 Casino Game Tabs */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {casinoList.map((g) => (
            <button
              key={g.slug}
              type="button"
              onClick={() => {
                setSelectedSlug(g.slug);
                setResultText(`${g.name} ready · Free Demo Mode`);
              }}
              className={`px-3.5 py-3 rounded-lg border text-left transition-colors cursor-pointer ${
                selectedSlug === g.slug
                  ? 'bg-[#F12E3B] border-[#F12E3B] text-white'
                  : 'bg-[#141720] border-white/10 text-[#C5CAD3] hover:bg-[#1A1F2C]'
              }`}
            >
              <div className="font-display font-bold text-xs truncate">{g.name}</div>
              <div className="text-[11px] opacity-75 font-mono tabular-nums mt-0.5">{g.rtpPercent}% RTP</div>
            </button>
          ))}
        </div>

        {/* Active Casino Table */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 rounded-xl bg-[#141720] border border-white/10 p-6 flex flex-col justify-between min-h-[380px]">
            {/* 1. SLOTS */}
            {selectedSlug === 'aviator-slots' && (
              <div className="space-y-6 my-auto text-center">
                <div className="text-xs text-[#9299A6] uppercase tracking-widest">
                  Jetline 5-Reel Aviation Slots · 3x=2.5x · 4x=8x · 5x=25x
                </div>
                <div className="grid grid-cols-5 gap-3 max-w-lg mx-auto">
                  {reels.map((sym, i) => (
                    <div
                      key={i}
                      className="aspect-square rounded-xl bg-[#080A10] border border-white/15 flex items-center justify-center text-4xl font-display font-bold text-white"
                    >
                      {sym}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={spinSlots}
                  className="px-8 py-3.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white font-display font-bold rounded-lg cursor-pointer"
                >
                  {busy ? 'Spinning...' : `SPIN REELS (KSh ${stake})`}
                </button>
              </div>
            )}

            {/* 2. ROULETTE */}
            {selectedSlug === 'obsidian-roulette' && (
              <div className="space-y-6 my-auto text-center">
                <div className="w-28 h-28 mx-auto rounded-full border-4 border-[#F12E3B] bg-[#080A10] flex flex-col items-center justify-center">
                  <span className="text-[11px] text-[#9299A6]">RESULT</span>
                  <span className="font-mono font-bold text-3xl text-white tabular-nums">
                    {rouletteResult === null ? '—' : rouletteResult}
                  </span>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {(['RED', 'BLACK', 'EVEN', 'ODD', 'ZERO'] as const).map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      onClick={() => setRouletteBet(choice)}
                      className={`px-4 py-2 text-xs font-semibold rounded-md border cursor-pointer ${
                        rouletteBet === choice
                          ? 'bg-[#F12E3B] border-[#F12E3B] text-white'
                          : 'bg-[#080A10] border-white/15 text-[#C5CAD3]'
                      }`}
                    >
                      {choice} {choice === 'ZERO' ? '(36x)' : '(2x)'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={spinRoulette}
                  className="px-8 py-3.5 bg-[#16A34A] hover:bg-[#15803D] text-white font-display font-bold rounded-lg cursor-pointer"
                >
                  {busy ? 'Spinning Wheel...' : `SPIN ROULETTE (KSh ${stake})`}
                </button>
              </div>
            )}

            {/* 3. BLACKJACK */}
            {selectedSlug === 'flight-blackjack' && (
              <div className="space-y-6 my-auto">
                <div className="space-y-2 text-center">
                  <div className="text-xs text-[#9299A6]">
                    Dealer ({dealerHand.length ? (bjActive ? dealerHand[0].val : handTotal(dealerHand)) : 0})
                  </div>
                  <div className="flex justify-center gap-2.5 min-h-[82px]">
                    {dealerHand.map((c, i) => (
                      <div
                        key={i}
                        className="w-16 h-22 rounded-lg bg-[#080A10] border border-white/20 flex flex-col items-center justify-center font-mono font-bold text-lg"
                      >
                        {bjActive && i === 1 ? '?' : `${c.rank}${c.suit}`}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="space-y-2 text-center">
                  <div className="text-xs text-[#9299A6]">
                    Player ({playerHand.length ? handTotal(playerHand) : 0})
                  </div>
                  <div className="flex justify-center gap-2.5 min-h-[82px]">
                    {playerHand.map((c, i) => (
                      <div
                        key={i}
                        className="w-16 h-22 rounded-lg bg-white text-[#080A10] flex flex-col items-center justify-center font-mono font-bold text-lg"
                      >
                        {c.rank}{c.suit}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex justify-center gap-3">
                  {!bjActive ? (
                    <button
                      type="button"
                      onClick={startBlackjack}
                      className="px-8 py-3 bg-[#F12E3B] hover:bg-[#D9202D] text-white font-display font-bold rounded-lg cursor-pointer"
                    >
                      DEAL HAND (KSh {stake})
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={bjHit}
                        className="px-6 py-3 bg-[#16A34A] hover:bg-[#15803D] text-white font-semibold rounded-lg cursor-pointer"
                      >
                        HIT
                      </button>
                      <button
                        type="button"
                        onClick={bjStand}
                        className="px-6 py-3 bg-amber-500 hover:bg-amber-400 text-[#080A10] font-semibold rounded-lg cursor-pointer"
                      >
                        STAND
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* 4. VIDEO POKER */}
            {selectedSlug === 'cyber-poker' && (
              <div className="space-y-6 my-auto text-center">
                <div className="text-xs text-[#9299A6]">
                  Jacks or Better 5-Card Draw · Tap cards to HOLD before drawing
                </div>
                <div className="flex justify-center gap-2.5 flex-wrap min-h-[104px]">
                  {pokerHand.map((c, idx) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={pokerPhase !== 'DRAW'}
                      onClick={() =>
                        setPokerHeld((h) => h.map((v, i) => (i === idx ? !v : v)))
                      }
                      className={`w-18 h-26 rounded-lg border-2 flex flex-col items-center justify-center font-mono font-bold text-lg transition-colors cursor-pointer ${
                        pokerHeld[idx]
                          ? 'bg-[#F12E3B]/20 border-[#F12E3B] text-white'
                          : 'bg-white border-white text-[#080A10]'
                      }`}
                    >
                      <span>{c.rank}{c.suit}</span>
                      {pokerHeld[idx] && <span className="text-[10px] mt-1">HELD</span>}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={dealOrDrawPoker}
                  className="px-8 py-3 bg-[#F12E3B] hover:bg-[#D9202D] text-white font-display font-bold rounded-lg cursor-pointer"
                >
                  {pokerPhase === 'DEAL' ? `DEAL 5 CARDS (KSh ${stake})` : 'DRAW REPLACEMENT CARDS'}
                </button>
              </div>
            )}

            {/* 5. WHEEL OF FORTUNE */}
            {selectedSlug === 'sky-wheel' && (
              <div className="space-y-6 my-auto text-center">
                <div className="relative w-52 h-52 mx-auto flex items-center justify-center">
                  <div className="absolute -top-2 z-10 w-0 h-0 border-l-[8px] border-r-[8px] border-t-[14px] border-l-transparent border-r-transparent border-t-[#F12E3B]" />
                  <div
                    className="w-48 h-48 rounded-full border-4 border-white/20 bg-[#080A10] flex items-center justify-center transition-transform duration-1000 ease-out"
                    style={{ transform: `rotate(${wheelAngle}deg)` }}
                  >
                    <RotateCw className="w-12 h-12 text-[#F12E3B]" />
                  </div>
                </div>
                <div className="text-xs font-mono text-[#9299A6]">
                  Sectors: {WHEEL_SECTORS.map((s) => `${s}x`).join(' · ')}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={spinWheel}
                  className="px-8 py-3.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white font-display font-bold rounded-lg cursor-pointer"
                >
                  {busy ? 'Spinning...' : `SPIN WHEEL (KSh ${stake})`}
                </button>
              </div>
            )}

            {/* 6. RADAR MINES */}
            {selectedSlug === 'radar-mines' && (
              <div className="space-y-4 my-auto text-center">
                <div className="grid grid-cols-5 gap-2 max-w-xs mx-auto">
                  {minesBoard.map((cell, idx) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={!minesActive || cell !== 'HIDDEN'}
                      onClick={() => clickMineCell(idx)}
                      className={`aspect-square rounded-md border text-sm font-bold transition-colors cursor-pointer ${
                        cell === 'SAFE'
                          ? 'bg-[#16A34A]/25 border-[#16A34A] text-[#16A34A]'
                          : cell === 'MINE'
                            ? 'bg-[#F12E3B]/25 border-[#F12E3B] text-[#F12E3B]'
                            : 'bg-[#080A10] border-white/15 hover:border-white/40 text-[#9299A6]'
                      }`}
                    >
                      {cell === 'SAFE' ? '✓' : cell === 'MINE' ? '✕' : ''}
                    </button>
                  ))}
                </div>
                <div className="flex justify-center gap-3">
                  {!minesActive ? (
                    <button
                      type="button"
                      onClick={startMines}
                      className="px-7 py-3 bg-[#F12E3B] hover:bg-[#D9202D] text-white font-display font-bold rounded-lg cursor-pointer"
                    >
                      START RADAR SWEEP (KSh {stake})
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={safeClicks === 0}
                      onClick={cashoutMines}
                      className="px-7 py-3 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-[#080A10] font-display font-bold rounded-lg cursor-pointer"
                    >
                      CASH OUT KSh {(stake * (1 + safeClicks * 0.28)).toFixed(2)}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="mt-6 pt-4 border-t border-white/10 text-xs text-center text-[#C5CAD3]">
              {resultText}
            </div>
          </div>

          {/* Stake Settings Panel */}
          <div className="lg:col-span-4 rounded-xl bg-[#141720] border border-white/10 p-5 space-y-4">
            <h3 className="font-display font-bold text-lg text-white">Table Stake</h3>
            <input
              type="number"
              min={10}
              max={25000}
              value={stake}
              onChange={(e) => setStake(Math.max(10, Number(e.target.value) || 10))}
              className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white tabular-nums focus:outline-none focus:border-[#F12E3B]"
            />
            <div className="grid grid-cols-4 gap-1.5">
              {[20, 50, 100, 500].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setStake(v)}
                  className="py-1.5 text-xs font-mono tabular-nums bg-[#080A10] hover:bg-white/10 border border-white/10 rounded text-[#C5CAD3] cursor-pointer"
                >
                  {v}
                </button>
              ))}
            </div>
            <div className="p-3.5 rounded-lg bg-[#080A10] border border-white/10 text-xs text-[#9299A6] leading-relaxed">
              All Casino Entertainment games operate in Free-to-Play Demonstration mode using segregated Demo Credits. Every settled round is logged in your Game History.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
