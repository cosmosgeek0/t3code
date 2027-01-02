// The composer passes the same pending question to the floating card above the form.
export function isQuestionDrawer(props: object) {
  const marker = "data-chat-composer-top-drawer";
  return marker in props && props[marker] === "true";
}
