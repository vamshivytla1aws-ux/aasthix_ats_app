"use client";

export default function StandaloneChatError({ reset }: { reset: () => void }) {
  return (
    <main data-chat-recovery className="mx-auto flex min-h-[70vh] max-w-lg flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">Chat couldn’t open</h1>
      <p>Try loading Chat again. If you were signed out, sign in to reconnect.</p>
      <div className="flex flex-wrap gap-3">
        <button className="rounded-lg bg-teal-700 px-4 py-2 text-white" type="button" onClick={reset}>Try again</button>
        <a className="rounded-lg border px-4 py-2" href="/login?next=%2Fchat-app">Sign in</a>
      </div>
    </main>
  );
}
