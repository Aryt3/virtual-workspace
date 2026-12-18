import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { SetupPage } from "@/features/auth/Setup";
import { SignInPage } from "@/features/auth/SignIn";
import { SignUpPage } from "@/features/auth/SignUp";
import { setTimeZone } from "@/lib/time";
import { SessionProvider, useSession } from "@/session";

export function App() {
  return (
    <SessionProvider>
      <Gate />
    </SessionProvider>
  );
}

function Gate() {
  const { me, loading, needsSetup, signOut } = useSession();
  const location = useLocation();
  setTimeZone(me?.timezone);

  if (loading) return null;
  if (!me)
    return (
      <Routes>
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/sign-up" element={<SignUpPage />} />
        <Route path="*" element={<Navigate to="/sign-in" replace state={{ from: location.pathname + location.search }} />} />
      </Routes>
    );
  if (needsSetup) return <SetupPage />;
  // The shell and the screens come back in the next commits.
  return (
    <div className="flex h-svh flex-col items-center justify-center gap-3">
      <p className="text-sm">Signed in as {me.name}</p>
      <Button variant="outline" onClick={signOut}>
        Sign out
      </Button>
    </div>
  );
}
