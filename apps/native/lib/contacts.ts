export type ContactKind = "user" | "business";

export type ContactSource = "saved" | "recent";

export type Contact = {
  contactId: string | null;
  kind: ContactKind;
  source: ContactSource;
  displayName: string;
  handle: string;
  nickname: string | null;
  canReceive: boolean;
  canSend: boolean;
  canRequest: boolean;
  lastUsedAt: number | null;
  sortAt: number;
};

function normalizeSearch(value: string) {
  return value.normalize("NFD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase("es-MX").trim();
}

// Keeps the saved order; a leading @ is dropped so "@ana" still matches handle "ana".
export function filterContacts<T extends Pick<Contact, "handle" | "displayName" | "nickname">>(
  contacts: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const needle = normalizeSearch(query).replace(/^@/, "").trim();

  if (!needle) {
    return contacts;
  }

  return contacts.filter((contact) =>
    [contact.handle, contact.displayName, contact.nickname ?? ""].some((field) =>
      normalizeSearch(field).includes(needle),
    ),
  );
}
