"use client";

/** A Client Component that takes a user-shaped prop (see page.tsx). */
export function ProbeCard({ user }: { user: { name: string } }) {
  return <p>Hello {user.name}</p>;
}
