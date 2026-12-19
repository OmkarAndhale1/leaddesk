import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Loader2 } from "lucide-react";
import { AdminDashboard } from "@/components/admin-dashboard";
import { getActiveServerAdminSession } from "@/lib/admin-auth-server";

export const metadata: Metadata = {
  title: "Leads Dashboard — LeadDesk Admin",
  description: "Manage, filter, review, and export business enquiries.",
};

async function AuthenticatedDashboardGate() {
  const session = await getActiveServerAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  return (
    <AdminDashboard
      csrfToken={session.csrf_token}
      sessionExpiresAt={session.expires_at}
    />
  );
}

export default function AdminHomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center gap-2 bg-background text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading LeadDesk Admin…</span>
        </div>
      }
    >
      <AuthenticatedDashboardGate />
    </Suspense>
  );
}
