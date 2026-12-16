import { useState, useRef, useEffect } from 'react';
import {
  ChevronDown,
  Home,
  LayoutDashboard,
  Plane,
  Gamepad2,
  BrainCircuit,
  User,
  ShieldCheck,
  History,
  Gift,
  Users,
  HelpCircle,
} from 'lucide-react';
import type { NavView, UserProfile } from '../types.ts';

interface NavbarProps {
  activeView: NavView;
  onNavigate: (view: NavView) => void;
  user: UserProfile | null;
  onSignIn: () => void;
  onOpenDeposit: () => void;
}

const ADMIN_ROLES = new Set([
  'SUPER_ADMIN',
  'FINANCE_ADMIN',
  'GAME_ADMIN',
  'SUPPORT_ADMIN',
  'MARKETING_ADMIN',
  'ANALYTICS_ADMIN',
]);

export default function Navbar({
  activeView,
  onNavigate,
  user,
  onSignIn,
  onOpenDeposit,
}: NavbarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const isAdmin = Boolean(user && ADMIN_ROLES.has(user.role));

  const go = (view: NavView) => {
    onNavigate(view);
    setMoreOpen(false);
  };

  return (
    <>
      {/* Top Bar — Clean 3-Zone Aviation Navigation matching AVIATOR X Mockup */}
      <header className="sticky top-0 z-40 h-16 bg-[#080A10]/95 border-b border-white/10">
        <div className="max-w-[1440px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Signature Italic AVIATOR X Logo */}
          <button
            type="button"
            onClick={() => go('home')}
            className="flex items-center gap-2 font-display font-bold italic text-xl tracking-tight whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F12E3B] rounded"
          >
            <svg width="28" height="22" viewBox="0 0 36 26" fill="none" aria-hidden="true">
              <path
                d="M34 3L16.5 11.2L8.2 7.8L4.8 9.6L11.2 14.3L3.5 19.6L6.4 21.8L15.4 17.6L19.6 23.5L22.8 21.4L21.2 14.8L34 3Z"
                fill="#F12E3B"
              />
              <path
                d="M34 3L16.5 11.2L21.2 14.8L34 3Z"
                fill="#FF7A85"
                fillOpacity="0.85"
              />
            </svg>
            <span className="text-white">
              AVIATOR<span className="text-[#F12E3B] ml-0.5">X</span>
            </span>
          </button>

          {/* Zone 2: 5 concise single-line nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#C5CAD3]">
            <button
              type="button"
              onClick={() => go('home')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
                activeView === 'home'
                  ? 'text-white border-[#F12E3B]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => go('dashboard')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
                activeView === 'dashboard'
                  ? 'text-white border-[#F12E3B]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => go('aviator')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
                activeView === 'aviator'
                  ? 'text-white border-[#F12E3B]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              Aviator
            </button>
            <button
              type="button"
              onClick={() => go('crash')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
                activeView === 'crash' || activeView === 'casino'
                  ? 'text-white border-[#F12E3B]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              Games
            </button>

            <div className="relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                className={`flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
                  ['ai', 'history', 'promotions', 'referrals', 'profile', 'support', 'admin'].includes(
                    activeView,
                  )
                    ? 'text-white border-[#F12E3B]'
                    : 'border-transparent hover:text-white'
                }`}
              >
                <span>Platform</span>
                <ChevronDown className="w-4 h-4" />
              </button>

              {moreOpen && (
                <div className="absolute right-0 mt-3 w-56 bg-[#111522] border border-white/10 rounded-xl shadow-2xl py-1.5 z-50">
                  <button
                    type="button"
                    onClick={() => go('ai')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <BrainCircuit className="w-4 h-4 text-[#9299A6]" />
                    <span>AI Intelligence</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go('casino')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Gamepad2 className="w-4 h-4 text-[#9299A6]" />
                    <span>Casino Lounge</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go('promotions')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Gift className="w-4 h-4 text-[#9299A6]" />
                    <span>Promotions</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go('referrals')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Users className="w-4 h-4 text-[#9299A6]" />
                    <span>Referrals</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go('history')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <History className="w-4 h-4 text-[#9299A6]" />
                    <span>Game History</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go('profile')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <User className="w-4 h-4 text-[#9299A6]" />
                    <span>Account & Wallet</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go('support')}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#C5CAD3] hover:text-white hover:bg-white/5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <HelpCircle className="w-4 h-4 text-[#9299A6]" />
                    <span>Support</span>
                  </button>
                  {isAdmin && (
                    <>
                      <div className="my-1 border-t border-white/10" />
                      <button
                        type="button"
                        onClick={() => go('admin')}
                        className="w-full px-4 py-2.5 text-left text-sm font-medium text-[#F12E3B] hover:bg-[#F12E3B]/10 flex items-center gap-2.5 cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>Control Center</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center shrink-0">
            {user ? (
              <button
                type="button"
                onClick={onOpenDeposit}
                className="px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:from-[#FF3A48] hover:to-[#DC1E2E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-[0_0_18px_rgba(241,46,59,0.35)]"
              >
                Deposit KES
              </button>
            ) : (
              <button
                type="button"
                onClick={onSignIn}
                className="px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:from-[#FF3A48] hover:to-[#DC1E2E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-[0_0_18px_rgba(241,46,59,0.35)]"
              >
                Sign Up
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Bottom Navigation matching Mobile Mockup (Home, Aviator, Games, AI Lab, Profile) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-[#080A10]/95 border-t border-white/10 grid grid-cols-5">
        {(
          [
            { id: 'home', label: 'Home', Icon: Home },
            { id: 'aviator', label: 'Aviator', Icon: Plane },
            { id: 'crash', label: 'Games', Icon: Gamepad2 },
            { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
            { id: 'profile', label: 'Profile', Icon: User },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active =
            activeView === id || (id === 'crash' && activeView === 'casino');
          return (
            <button
              key={id}
              type="button"
              onClick={() => go(id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                active ? 'text-[#F12E3B]' : 'text-[#9299A6]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="whitespace-nowrap">{label}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
