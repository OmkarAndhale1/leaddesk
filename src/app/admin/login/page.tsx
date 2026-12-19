import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Layers, ShieldCheck } from "lucide-react";
import { AdminLoginForm } from "@/components/admin-login-form";

export const metadata: Metadata = {
  title: "Admin Sign In — LeadDesk",
  description: "Sign in to the LeadDesk administration workspace.",
};

export default function AdminLoginPage() {
  return (
    <div className="flex min-h-full flex-col bg-background">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-md"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-navy text-white">
              <Layers className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-lg font-semibold tracking-tight">
              LeadDesk
            </span>
          </Link>

          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-navy"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to enquiry form</span>
          </Link>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-16">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-xs sm:p-8">
          <div className="mb-6">
            <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-navy">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-navy">
              Admin sign in
            </h1>
            <p className="mt-1.5 text-sm leading-6 text-slate-600">
              Enter your administrator password to start a secure, revocable
              session.
            </p>
          </div>

          <AdminLoginForm />

          <p className="mt-6 border-t border-slate-100 pt-4 text-xs leading-5 text-slate-500">
            Protected by scrypt password verification, HTTP-only session
            cookies, CSRF checks, and login rate limiting.
          </p>
        </div>
      </main>
    </div>
  );
}
