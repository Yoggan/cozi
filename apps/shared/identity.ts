export function contactLabel(contact: {
  displayName: string;
  nickname: string | null;
  handle: string;
  source: "saved" | "recent";
}) {
  const name = contact.nickname ?? contact.displayName;
  const recent = contact.source === "recent" ? ", reciente" : "";

  return `${name}, @${contact.handle}${recent}`;
}

/** The caller owns validation and supplies the handle without its optional @. */
export function handleGuidance(handle: string, valid: boolean) {
  if (valid) {
    return "Tu @handle será permanente cuando lo guardes.";
  }

  if (handle.length > 0 && handle.length < 3) {
    return "Escribe al menos 3 caracteres después de la @.";
  }

  return "Usa de 3 a 20 caracteres. Solo letras sin acentos, números o guiones bajos.";
}
