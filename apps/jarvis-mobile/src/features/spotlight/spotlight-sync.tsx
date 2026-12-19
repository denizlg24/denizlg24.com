import { JarvisNative, type SpotlightItem } from "@modules/jarvis-native";
import { useEffect } from "react";
import { useSemesterOverview } from "@/api/calendar";
import { useContacts } from "@/api/contacts";
import { useNotes } from "@/api/notes";
import { contactItems, courseItems, noteItems } from "./items";

function index(domain: SpotlightItem["domain"], items: SpotlightItem[]) {
  void JarvisNative?.indexSpotlight(domain, JSON.stringify(items)).catch(
    () => undefined,
  );
}

/**
 * Re-indexes each domain from the cached lists whenever they change. A tapped
 * result is opened by `JarvisRuntime`, which owns the pending link.
 */
export function SpotlightSync() {
  const notes = useNotes();
  const contacts = useContacts();
  const overview = useSemesterOverview();

  useEffect(() => {
    if (notes.data) index("notes", noteItems(notes.data));
  }, [notes.data]);
  useEffect(() => {
    if (contacts.data) index("contacts", contactItems(contacts.data.contacts));
  }, [contacts.data]);
  useEffect(() => {
    if (overview.data) index("courses", courseItems(overview.data.courses));
  }, [overview.data]);

  return null;
}
