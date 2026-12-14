import { Link } from "@tanstack/react-router";

import { Avatar } from "@/components/cozi";

export default function UserMenu({ name, src }: { name: string; src?: string | null }) {
  return (
    <Link
      to="/profile"
      aria-label="Perfil"
      className="grid size-11 place-items-center rounded-full ring-offset-2 ring-offset-background hover:opacity-90"
      activeProps={{ className: "ring-2 ring-highlight" }}
    >
      <Avatar name={name} src={src} size="sm" />
    </Link>
  );
}
