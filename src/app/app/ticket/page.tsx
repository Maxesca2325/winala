import type { Metadata } from "next";
import { TicketView } from "@/components/ticket-view";

export const metadata: Metadata = { title: "Mon ticket" };

export default function TicketPage() {
  return <TicketView />;
}
