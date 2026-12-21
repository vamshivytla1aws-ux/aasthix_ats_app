import ChatPage from "@/app/(dashboard)/chat/page";
import { headers } from "next/headers";

export default function ChatDesktopPage() {
  const embeddedAndroid = /\bAasthixAndroid\//i.test(headers().get("user-agent") ?? "");
  return (
    <div data-chat-android={embeddedAndroid || undefined} className="h-dvh w-full overflow-hidden bg-[#09090b]">
      <ChatPage />
    </div>
  );
}
