import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { Loader2 } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { useAuth } from "@/lib/auth";
import { settingsPagePath } from "@/lib/settings-pages";
import { useToast } from "@/hooks/use-toast";

/** Where Spotify returns the user: hands the code to the server, then goes back to Settings. */
export default function SpotifyCallbackPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const started = useRef(false);
  const { user } = useAuth();

  useEffect(() => {
    // The code works once; React may run effects twice in development.
    // Signed out: wait, so the login redirect keeps this address and its code.
    if (!user || started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const finish = async () => {
      try {
        if (!code || !state) throw new Error("Spotify access was not granted");
        await apiRequest("POST", "/api/spotify/callback", { code, state });
        queryClient.removeQueries({ queryKey: ["music"] });
        queryClient.removeQueries({ queryKey: ["/api/spotify"] });
        toast({ title: "Spotify connected" });
      } catch (error) {
        toast({
          title: "Could not connect Spotify",
          description: apiErrorMessage(error),
          variant: "destructive",
        });
      }
      navigate(settingsPagePath("connections"), { replace: true });
    };
    void finish();
  }, [user, navigate, toast]);

  return (
    <div className="flex h-full items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin" aria-label="Connecting Spotify" />
    </div>
  );
}
