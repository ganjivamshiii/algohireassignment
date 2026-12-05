import { GraduationCap, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getSession, setSession } from '@/lib/api';
import { navigate, useHashRoute } from '@/lib/hooks';
import Candidate from '@/pages/Candidate';
import Home from '@/pages/Home';
import Staff from '@/pages/Staff';
import Verify from '@/pages/Verify';

export default function App() {
  const route = useHashRoute();
  const session = getSession();

  let page;
  if (route.startsWith('/verify/')) page = <Verify token={route.slice('/verify/'.length)} />;
  else if (route.startsWith('/candidate') && session?.role === 'candidate') page = <Candidate session={session} />;
  else if (route.startsWith('/staff') && session && session.role !== 'candidate') page = <Staff session={session} />;
  else page = <Home />;

  return (
    <div className="min-h-screen">
      <header className="bg-background border-b">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
          <a href="#/" className="flex items-center gap-2 font-semibold">
            <GraduationCap className="size-5" /> ParikshaHub
          </a>
          {session && (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-muted-foreground">
                {session.role === 'candidate' ? session.applicationNo : `${session.username} · ${session.role}`}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSession(null);
                  navigate('/');
                }}
              >
                <LogOut /> Sign out
              </Button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">{page}</main>
    </div>
  );
}
