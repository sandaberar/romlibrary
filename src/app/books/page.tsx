"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";

type Area = { id: string; name: string; state: string };

type Book = {
  id: string;
  title: string;
  author: string;
  publication_year: number | null;
  language: string;
  category: string;
  description: string | null;
  available_now: boolean;
  copies_total: number;
  area_id: string;
  created_at: string;
  owner_user_id: string;
};

const titleOrder = new Intl.Collator("ro", { sensitivity: "base", numeric: true });

function cleanText(value: string) {
  return value.normalize("NFC").replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
}

function searchText(value: string) {
  return cleanText(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const PAGE_SIZE = 50;
const favoritesKey = "romlibrary.favorites";

function readFavorites(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(favoritesKey) || "[]");
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const GENRES = [
  "Fiction",
  "Poetry",
  "Children",
  "History",
  "Biography",
  "Science",
  "Philosophy",
  "Cooking",
  "Other",
];

type SortOption = "title" | "author" | "genre" | "area" | "date";

type RequestPanelState = {
  open: boolean;
  loading: boolean;
  error: string | null;
  giverEmail: string | null;
  bookId: string | null;
  title: string;
  author: string;
};

type DetailsPanelState = {
  open: boolean;
  book: Book | null;
  isEditing: boolean;
  editData: Partial<Book> | null;
  isSaving: boolean;
};

const bookFields =
  "id,title,author,publication_year,language,category,description,available_now,copies_total,area_id,created_at,owner_user_id";

function ShareBook({ book }: { book: Book }) {
  const [message, setMessage] = useState("");
  const [manualLink, setManualLink] = useState("");

  async function share() {
    const url = new URL("/books", window.location.origin);
    url.searchParams.set("book", book.id);
    setMessage("");
    setManualLink("");

    if (navigator.share) {
      try {
        await navigator.share({ title: book.title, url: url.href });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }

    try {
      await navigator.clipboard.writeText(url.href);
      setMessage("Link copied!");
    } catch {
      setManualLink(url.href);
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button type="button" onClick={share}
        className="cursor-pointer rounded-lg border border-[var(--line)] px-4 py-2.5 font-semibold">
        Share book
      </button>
      <span role="status" className="text-sm">{message}</span>
      {manualLink && (
        <label className="w-full text-sm">
          Copy this link
          <input readOnly value={manualLink} onFocus={e => e.target.select()} className="mt-1 w-full rounded p-2" />
        </label>
      )}
    </div>
  );
}

export default function BooksPage() {
  const [areas, setAreas] = useState<Area[]>([]);
  const [rows, setRows] = useState<Book[]>([]);
  const [rowCount, setRowCount] = useState<number>(0);

  const [favorites, setFavorites] = useState<string[]>([]);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const favoriteIds = favoritesOnly ? favorites : null;

  useEffect(() => {
    function syncFavorites(event?: StorageEvent) {
      if (event?.key && event.key !== favoritesKey) return;
      setFavorites(readFavorites());
    }

    syncFavorites();
    window.addEventListener("storage", syncFavorites);
    return () => window.removeEventListener("storage", syncFavorites);
  }, []);

  function toggleFavorite(id: string) {
    const saved = readFavorites();
    const next = saved.includes(id) ? saved.filter(item => item !== id) : [...saved, id];

    try {
      localStorage.setItem(favoritesKey, JSON.stringify(next));
      setFavorites(next);
      setSaveError(false);
      if (favoritesOnly && books.length === 1 && page > 1) setPage(page - 1);
    } catch {
      setSaveError(true);
    }
  }

  const [q, setQ] = useState("");
  const [areaId, setAreaId] = useState<string>("all");
  const [genre, setGenre] = useState<string>("all");
  const [onlyAvailable, setOnlyAvailable] = useState<boolean>(true);
  const [sortBy, setSortBy] = useState<SortOption>("date");
  const [page, setPage] = useState<number>(1);

  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [areaError, setAreaError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [requestPanel, setRequestPanel] = useState<RequestPanelState>({
    open: false,
    loading: false,
    error: null,
    giverEmail: null,
    bookId: null,
    title: "",
    author: "",
  });

  const [detailsPanel, setDetailsPanel] = useState<DetailsPanelState>({
    open: false,
    book: null,
    isEditing: false,
    editData: null,
    isSaving: false,
  });

  const [linkMessage, setLinkMessage] = useState("");

  function closeDetails() {
    setDetailsPanel({ open: false, book: null, isEditing: false, editData: null, isSaving: false });
    const url = new URL(window.location.href);
    if (url.searchParams.has("book")) {
      url.searchParams.delete("book");
      window.history.replaceState(window.history.state, "", url);
    }
  }

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("book");
    if (id === null) return;
    const controller = new AbortController();

    // A shared book can be on another page or already on loan.
    async function openBook() {
      if (!id || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) {
        setLinkMessage("This book link is invalid.");
        return;
      }
      const { data, error } = await supabase
        .from("books")
        .select(bookFields)
        .eq("id", id)
        .abortSignal(controller.signal)
        .maybeSingle();

      if (controller.signal.aborted) return;
      if (error || !data) {
        setLinkMessage(error ? "Couldn’t open this book. Try refreshing the page." : "This book is no longer listed.");
        return;
      }
      setDetailsPanel(current => current.open ? current : {
        open: true, book: data, isEditing: false, editData: null, isSaving: false
      });
    }

    openBook();
    return () => controller.abort();
  }, []);

  const areaById = useMemo(
    () => new Map(areas.map((a) => [a.id, `${a.name}, ${a.state}`])),
    [areas]
  );

  function makeMailto(giverEmailAddr: string, title: string, author: string) {
    const subject = encodeURIComponent(`Book request: ${title}`);
    const body = encodeURIComponent(
      `Hi!\n\nI would like to borrow:\n- ${title} by ${author}\n\nThanks!`
    );
    return `mailto:${giverEmailAddr}?subject=${subject}&body=${body}`;
  }

  async function openRequestPanel(bookId: string, title: string, author: string) {
    setRequestPanel({
      open: true,
      loading: true,
      error: null,
      giverEmail: null,
      bookId,
      title,
      author,
    });

    const res = await fetch("/api/giver-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bookId }),
    });

    const json = await res.json();
    if (!res.ok) {
      setRequestPanel((p) => ({
        ...p,
        loading: false,
        error: json.error ?? "Unknown error",
      }));
      return;
    }

    setRequestPanel((p) => ({
      ...p,
      loading: false,
      giverEmail: json.email as string,
    }));
  }

  async function copyEmail(email: string) {
    try {
      await navigator.clipboard.writeText(email);
      alert("Copied email to clipboard.");
    } catch {
      prompt("Copy this email:", email);
    }
  }

  function openEditMode() {
    if (detailsPanel.book) {
      setDetailsPanel((p) => ({
        ...p,
        isEditing: true,
        editData: { ...p.book! },
      }));
    }
  }

  function closeEditMode() {
    setDetailsPanel((p) => ({
      ...p,
      isEditing: false,
      editData: null,
    }));
  }

  async function saveEdit() {
    if (!detailsPanel.book || !detailsPanel.editData) return;

    setDetailsPanel((p) => ({ ...p, isSaving: true }));

    const { data: authData } = await supabase.auth.getSession();
    const token = authData.session?.access_token;

    const res = await fetch(`/api/books/${detailsPanel.book.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: token ? `Bearer ${token}` : "",
      },
      body: JSON.stringify(detailsPanel.editData),
    });

    const json = await res.json();

    if (!res.ok) {
      alert(`Error: ${json.error ?? "Unknown error"}`);
      setDetailsPanel((p) => ({ ...p, isSaving: false }));
      return;
    }

    setDetailsPanel((p) => ({
      ...p,
      isSaving: false,
      isEditing: false,
      editData: null,
      book: { ...p.book!, ...p.editData! },
    }));

    // Refresh book list
    setPage(1);
    setRetry(n => n + 1);
  }

  async function deleteBook() {
    if (!detailsPanel.book) return;

    if (!confirm("Are you sure you want to delete this book?")) return;

    setDetailsPanel((p) => ({ ...p, isSaving: true }));

    const { data: authData } = await supabase.auth.getSession();
    const token = authData.session?.access_token;

    const res = await fetch(`/api/books/${detailsPanel.book.id}`, {
      method: "DELETE",
      headers: {
        authorization: token ? `Bearer ${token}` : "",
      },
    });

    const json = await res.json();

    if (!res.ok) {
      alert(`Error: ${json.error ?? "Unknown error"}`);
      setDetailsPanel((p) => ({ ...p, isSaving: false }));
      return;
    }

    closeDetails();
    setPage(1);
    setRetry(n => n + 1);
  }

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.getUser();
      setUserEmail(data.user?.email ?? null);
      setUserId(data.user?.id ?? null);
    })();

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserEmail(session?.user?.email ?? null);
      setUserId(session?.user?.id ?? null);
    });

    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadAreas() {
      const { data, error } = await supabase
        .from("areas")
        .select("id,name,state")
        .eq("is_active", true)
        .order("name")
        .abortSignal(controller.signal);

      if (controller.signal.aborted) return;
      setAreaError(Boolean(error));
      if (!error) setAreas(data ?? []);
    }

    loadAreas();
    return () => controller.abort();
  }, [retry]);

  const term = searchText(q);
  const start = (page - 1) * PAGE_SIZE;
  // Search and title sorting need all matching books before we split them into pages.
  const offset = term || sortBy === "title" ? null : start;
  const matches = useMemo(() => {
    if (!term) return rows;
    return rows.filter(book =>
      searchText(book.title).includes(term) || searchText(book.author ?? "").includes(term)
    );
  }, [rows, term]);
  const books = offset === null ? matches.slice(start, start + PAGE_SIZE) : rows;
  const total = offset === null ? matches.length : rowCount;

  useEffect(() => {
    const controller = new AbortController();

    async function loadBooks() {
      setLoading(true);
      setError(null);

      if (favoriteIds?.length === 0) {
        setRows([]);
        setRowCount(0);
        setLoading(false);
        return;
      }

      const columns = sortBy === "area" ? bookFields + ",areas(name,state)" : bookFields;
      let query = supabase.from("books").select(columns, { count: "exact" });

      // Apply filters
      if (favoriteIds) query = query.in("id", favoriteIds);
      if (onlyAvailable) query = query.eq("available_now", true);
      if (areaId !== "all") query = query.eq("area_id", areaId);
      if (genre !== "all") query = query.eq("category", genre);

      if (sortBy === "author") {
        query = query.order("author", { ascending: true });
      } else if (sortBy === "genre") {
        query = query.order("category", { ascending: true });
      } else if (sortBy === "area") {
        // Sort before pagination so the order continues across pages.
        query = query
          .order("areas(name)", { nullsFirst: false })
          .order("areas(state)", { nullsFirst: false })
          .order("title")
          .order("id");
      } else if (sortBy === "date") {
        query = query.order("created_at", { ascending: false });
      }
      if (sortBy !== "area") query = query.order("id");

      const loaded: Book[] = [];
      const batchSize = offset === null ? 250 : PAGE_SIZE;
      let totalRows = 0;
      do {
        const from = offset ?? loaded.length;
        const { data, count, error } = await query
          .range(from, from + batchSize - 1)
          .abortSignal(controller.signal)
          .overrideTypes<Book[], { merge: false }>();

        if (controller.signal.aborted) return;
        if (error) {
          setError("Couldn’t load the books.");
          setLoading(false);
          return;
        }
        loaded.push(...data);
        totalRows = count ?? loaded.length;
        if (!data.length) break;
      } while (offset === null && loaded.length < totalRows);

      if (sortBy === "title") {
        loaded.sort((a, b) => titleOrder.compare(cleanText(a.title), cleanText(b.title)));
      }
      setRows(loaded);
      setRowCount(totalRows);
      setLoading(false);
    }

    loadBooks();
    return () => controller.abort();
  }, [offset, areaId, genre, onlyAvailable, sortBy, retry, favoriteIds]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function onChangeSearch(v: string) {
    setQ(v);
    setPage(1);
  }

  function onChangeArea(v: string) {
    setAreaId(v);
    setPage(1);
  }

  function onChangeGenre(v: string) {
    setGenre(v);
    setPage(1);
  }

  function onChangeSort(v: string) {
    setSortBy(v as SortOption);
    setPage(1);
  }

  const mailtoHref =
    requestPanel.giverEmail && requestPanel.open
      ? makeMailto(requestPanel.giverEmail, requestPanel.title, requestPanel.author)
      : "#";

  const isBookOwner = detailsPanel.book && userId && detailsPanel.book.owner_user_id === userId;

  return (
    <main className="book-catalog p-4 sm:p-6 wrap-anywhere max-sm:[&_button]:min-h-11" style={{ maxWidth: 1200, margin: "0 auto" }}>
      <style>{`
        .book-catalog {
          --surface: #fff;
          --secondary: #f5f5f5;
          --line: #d4d4d4;
          --muted: #595959;
          --available: #166534;
          --danger: #b91c1c;
          --edit: #92400e;
        }

        @media (prefers-color-scheme: dark) {
          .book-catalog {
            color-scheme: dark;
            --surface: #191919;
            --secondary: #292929;
            --line: #525252;
            --muted: #bfbfbf;
            --available: #86efac;
            --danger: #fca5a5;
            --edit: #fcd34d;
          }
        }

        .book-catalog :is(input:not([type="checkbox"]), select, textarea) {
          background: var(--surface);
          border: 1px solid #808080;
        }

        .book-catalog input::placeholder {
          color: var(--muted);
        }

        .book-catalog {
          --book-link: #174e79;
          --row-hover: #f5f8fb;
        }
        @media (prefers-color-scheme: dark) {
          .book-catalog {
            --book-link: #a7cfff;
            --row-hover: #222a33;
          }
        }

        .book-catalog .catalog-table th {
          padding: 11px 10px;
          color: var(--muted);
          text-align: left;
          font-size: 13px;
          font-weight: 700;
          white-space: nowrap;
          background: var(--secondary);
        }

        .book-catalog .catalog-table td {
          padding: 9px 10px;
          vertical-align: middle;
        }

        .book-catalog .catalog-table tbody tr:hover {
          background: var(--row-hover) !important;
        }

        .book-catalog .catalog-title {
          display: inline-block;
          max-width: 100%;
          padding: 0;
          border: 0;
          background: transparent;
          color: var(--book-link);
          font-weight: 700;
          line-height: 1.35;
          text-align: left;
          text-decoration: underline;
          text-decoration-thickness: 1px;
          text-underline-offset: 3px;
          overflow-wrap: anywhere;
          cursor: pointer;
        }

        .book-catalog .catalog-title:hover {
          text-decoration-thickness: 2px;
        }

        .book-catalog .catalog-title:focus-visible,
        .book-catalog .catalog-row-actions > :focus-visible {
          outline: 2px solid var(--book-link);
          outline-offset: 3px;
        }

        .book-catalog .catalog-row-actions {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
        }

        .book-catalog .catalog-favorite-button,
        .book-catalog .catalog-row-action {
          display: inline-flex;
          flex: none;
          align-items: center;
          justify-content: center;
          min-height: 34px;
          white-space: nowrap;
          cursor: pointer;
          border-radius: 6px;
        }

        .book-catalog .catalog-favorite-button {
          width: 34px;
          color: var(--muted);
          font-size: 21px;
          line-height: 1;
        }

        .book-catalog .catalog-favorite-button[aria-pressed="true"] {
          color: var(--edit);
        }

        .book-catalog .catalog-row-action {
          min-width: 76px;
          padding: 6px 10px;
          border: 1px solid var(--line);
          background: var(--surface);
          color: var(--foreground);
          font-size: 12px;
          font-weight: 700;
          text-decoration: none;
        }

        .book-catalog .catalog-row-action--primary {
          border-color: var(--foreground);
          background: var(--foreground);
          color: var(--background);
        }

        /* On desktop, owners manage books from their clickable titles. Keep mobile controls intact. */
        @media (min-width: 48rem) {
          .book-catalog .catalog-row-action--mobile-only {
            display: none;
          }
        }

        @media (max-width: 47.999rem) {
          .book-catalog .catalog-table td {
            padding: 6px 8px;
          }

          .book-catalog .catalog-favorite-button,
          .book-catalog .catalog-row-action {
            min-height: 44px;
          }
          .book-catalog .catalog-favorite-button {
            width: 44px;
          }
        }
      `}</style>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
          alignItems: "baseline",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 34, fontWeight: 900, letterSpacing: -0.4, color: "var(--foreground)" }}>
            Books
          </h1>
          <p style={{ marginTop: 6, color: "var(--muted)" }}>
            Search, filter, and sort books in our library.
          </p>
        </div>
        <nav style={{ color: "var(--muted)" }}>
          <a href="/">Home</a> • <a href="/give">Give a book</a> •{" "}
          <a href="/admin/home">Admin</a>
        </nav>
      </header>

      <section className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_repeat(4,180px)] [&_label]:min-w-0 [&_select]:min-h-11">
        <label className="sm:col-span-2 lg:col-span-1" style={{ color: "var(--foreground)" }}>
          Search (Title or Author)
          <input
            value={q}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder="Try Cartarescu or Cărtărescu"
            style={{
              display: "block",
              width: "100%",
              padding: 10,
              borderRadius: 10,
              color: "var(--foreground)",
            }}
          />
        </label>

        <label style={{ color: "var(--foreground)" }}>
          Area
          <select
            value={areaId}
            onChange={(e) => onChangeArea(e.target.value)}
            style={{
              display: "block",
              width: "100%",
              padding: 10,
              borderRadius: 10,
              color: "var(--foreground)",
            }}
          >
            <option value="all">All areas</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>

        <label style={{ color: "var(--foreground)" }}>
          Genre
          <select
            value={genre}
            onChange={(e) => onChangeGenre(e.target.value)}
            style={{
              display: "block",
              width: "100%",
              padding: 10,
              borderRadius: 10,
              color: "var(--foreground)",
            }}
          >
            <option value="all">All genres</option>
            {GENRES.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>

        <label style={{ color: "var(--foreground)" }}>
          Sort by
          <select
            value={sortBy}
            onChange={(e) => onChangeSort(e.target.value)}
            style={{
              display: "block",
              width: "100%",
              padding: 10,
              borderRadius: 10,
              color: "var(--foreground)",
            }}
          >
            <option value="date">Newest first</option>
            <option value="title">Title (A-Z)</option>
            <option value="author">Author (A-Z)</option>
            <option value="genre">Genre (A-Z)</option>
            <option value="area">Area (A-Z)</option>
          </select>
        </label>

        <label className="min-h-11" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--foreground)" }}>
          <input
            type="checkbox"
            checked={onlyAvailable}
            onChange={(e) => {
              setOnlyAvailable(e.target.checked);
              setPage(1);
            }}
          />
          Available only
        </label>
      </section>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          aria-pressed={favoritesOnly}
          className="min-h-11 cursor-pointer rounded-lg border px-3 text-sm font-semibold aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]"
          onClick={() => {
            setFavoritesOnly(!favoritesOnly);
            setPage(1);
          }}
        >
          ★ Favorites only
        </button>
        <span className="text-sm text-[var(--muted)]">Saved in this browser</span>
      </div>
      {saveError && <p role="alert">Couldn’t save favorites. Check your browser’s storage settings.</p>}

      {linkMessage && <p role="alert" className="mt-3">{linkMessage}</p>}
      <div role="status" style={{ marginTop: 10, fontSize: 13 }}>
        {loading ? "Loading books…" : !error && `${total} ${total === 1 ? "result" : "results"}`}
        {!userEmail && !error && " • Log in to request a book"}
      </div>

      {(error || areaError) && (
        <div role="alert" style={{ marginTop: 12 }}>
          {error || "Couldn’t load the area filter."}{" "}
          <button onClick={() => setRetry((n) => n + 1)} style={{ textDecoration: "underline" }}>
            Try again
          </button>
        </div>
      )}

      {/* Table view — fixed desktop columns; cards on smaller screens. */}
      <section hidden={loading || !!error} style={{ marginTop: 16, overflowX: "auto" }}>
        <table
          className="catalog-table max-md:block"
          style={{
            width: "100%",
            tableLayout: "fixed",
            borderCollapse: "collapse",
            fontSize: 14,
          }}
        >
          <thead className="max-md:sr-only">
            <tr style={{ borderBottom: "1px solid var(--line)" }}>
              <th scope="col" style={{ width: "30%" }}>Title</th>
              <th scope="col" style={{ width: "22%" }}>Author</th>
              <th scope="col" style={{ width: "14%" }}>Genre</th>
              <th scope="col" style={{ width: "14%" }}>Status</th>
              <th scope="col" style={{ width: "20%" }}>Actions</th>
            </tr>
          </thead>
          <tbody className="max-md:grid max-md:gap-3">
            {books.map((b) => (
              <tr
                key={b.id}
                className="max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:rounded-xl max-md:border max-md:border-[var(--line)] max-md:p-2"
                style={{
                  borderBottom: "1px solid var(--line)",
                  backgroundColor: b.available_now ? "var(--surface)" : "var(--secondary)",
                }}
              >
                <td className="max-md:col-span-2 max-md:text-lg" style={{ minWidth: 0 }}>
                  <button
                    type="button"
                    className="catalog-title"
                    aria-label={`View details for ${b.title}`}
                    onClick={() => setDetailsPanel({ open: true, book: b, isEditing: false, editData: null, isSaving: false })}
                  >
                    {b.title}
                  </button>
                  {b.publication_year && (
                    <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{b.publication_year}</div>
                  )}
                </td>
                <td className="max-md:col-span-2" style={{ color: "var(--muted)" }}>{b.author}</td>
                <td style={{ color: "var(--muted)", whiteSpace: "nowrap", overflowWrap: "normal" }}>{b.category}</td>
                <td style={{ color: b.available_now ? "var(--available)" : "var(--muted)", whiteSpace: "nowrap", overflowWrap: "normal", fontWeight: 600 }}>
                  {b.available_now ? "Available" : "Not available"}
                </td>
                <td className="max-md:col-span-2">
                  <div className="catalog-row-actions">
                    <button
                      type="button"
                      className="catalog-favorite-button"
                      aria-label={`Favorite ${b.title}`}
                      aria-pressed={favorites.includes(String(b.id))}
                      title={favorites.includes(String(b.id)) ? "Remove from favorites" : "Add to favorites"}
                      onClick={() => toggleFavorite(String(b.id))}
                    >
                      {favorites.includes(String(b.id)) ? "★" : "☆"}
                    </button>
                    {userEmail && userId === b.owner_user_id ? (
                      <button
                        type="button"
                        className="catalog-row-action catalog-row-action--mobile-only"
                        onClick={() => setDetailsPanel({ open: true, book: b, isEditing: true, editData: { ...b }, isSaving: false })}
                      >
                        Edit
                      </button>
                    ) : userEmail ? (
                      <button
                        type="button"
                        className="catalog-row-action catalog-row-action--primary"
                        onClick={() => openRequestPanel(b.id, b.title, b.author)}
                      >
                        Request
                      </button>
                    ) : (
                      <a href="/login" className="catalog-row-action">
                        Login
                      </a>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {books.length === 0 && !loading && (
          <div style={{ textAlign: "center", padding: "40px 20px", color: "var(--muted)" }}>
            {!favoritesOnly ? "No books found." : favorites.length === 0
              ? "No favorites yet. Turn off Favorites only and tap a star to save a book."
              : "No favorites match these filters. Try clearing filters or unchecking Available only."}
          </div>
        )}
      </section>

      {/* Pagination */}
      <footer
        style={{
          display: loading || error || totalPages === 1 ? "none" : "flex",
          gap: 8,
          marginTop: 18,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <button
          disabled={page <= 1}
          onClick={() => setPage((p) => p - 1)}
          style={{
            padding: "8px 12px",
            borderRadius: 6,
            border: "1px solid var(--line)",
            background: page <= 1 ? "var(--secondary)" : "var(--surface)",
            color: "var(--foreground)",
            cursor: page <= 1 ? "not-allowed" : "pointer",
          }}
        >
          Prev
        </button>

        <div style={{ color: "var(--muted)", fontSize: 13 }}>
          Page {page} / {Math.max(1, totalPages)}
        </div>

        <button
          disabled={page >= totalPages}
          onClick={() => setPage((p) => p + 1)}
          style={{
            padding: "8px 12px",
            borderRadius: 6,
            border: "1px solid var(--line)",
            background: page >= totalPages ? "var(--secondary)" : "var(--surface)",
            color: "var(--foreground)",
            cursor: page >= totalPages ? "not-allowed" : "pointer",
          }}
        >
          Next
        </button>
      </footer>

      {/* Details Modal */}
      {detailsPanel.open && detailsPanel.book ? (
        <div
          onClick={closeDetails}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,.45)",
            display: "grid",
            placeItems: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <div
            className="min-w-0 max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(600px, 100%)",
              background: "var(--surface)",
              borderRadius: 14,
              border: "1px solid var(--line)",
              padding: 24,
              boxShadow: "0 20px 60px rgba(0,0,0,.25)",
            }}
          >
            <div className="items-start [&>button]:shrink-0" style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900, color: "var(--foreground)" }}>
                  {detailsPanel.isEditing ? "Edit Book" : detailsPanel.book.title}
                </h2>
                {!detailsPanel.isEditing && (
                  <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 14 }}>
                    by {detailsPanel.book.author}
                  </p>
                )}
              </div>
              <button
                onClick={closeDetails}
                style={{
                  border: "1px solid var(--line)",
                  background: "var(--surface)",
                  borderRadius: 10,
                  padding: "8px 10px",
                  cursor: "pointer",
                  color: "var(--foreground)",
                  fontWeight: 700,
                }}
              >
                Close
              </button>
            </div>

            {detailsPanel.isEditing && detailsPanel.editData ? (
              <div style={{ borderTop: "1px solid var(--line)", paddingTop: 16 }}>
                <div style={{ display: "grid", gap: 12 }}>
                  <label style={{ color: "var(--foreground)" }}>
                    Title
                    <input
                      value={detailsPanel.editData.title || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, title: e.target.value } }))}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    />
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Author
                    <input
                      value={detailsPanel.editData.author || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, author: e.target.value } }))}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    />
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Genre
                    <select
                      value={detailsPanel.editData.category || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, category: e.target.value } }))}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    >
                      {GENRES.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Area
                    <select
                      value={detailsPanel.editData.area_id || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, area_id: e.target.value } }))}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    >
                      {areas.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}, {a.state}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Publication Year
                    <input
                      value={detailsPanel.editData.publication_year || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, publication_year: e.target.value ? Number(e.target.value) : null } }))}
                      inputMode="numeric"
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    />
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Language
                    <input
                      value={detailsPanel.editData.language || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, language: e.target.value } }))}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    />
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Copies Total
                    <input
                      type="number"
                      min={1}
                      value={detailsPanel.editData.copies_total || 1}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, copies_total: Number(e.target.value) } }))}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    />
                  </label>

                  <label style={{ color: "var(--foreground)" }}>
                    Description
                    <textarea
                      value={detailsPanel.editData.description || ""}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, description: e.target.value } }))}
                      rows={4}
                      style={{
                        display: "block",
                        width: "100%",
                        padding: 10,
                        borderRadius: 8,
                        color: "var(--foreground)",
                        marginTop: 6,
                      }}
                    />
                  </label>

                  <label style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--foreground)" }}>
                    <input
                      type="checkbox"
                      checked={detailsPanel.editData.available_now ?? false}
                      onChange={(e) => setDetailsPanel((p) => ({ ...p, editData: { ...p.editData!, available_now: e.target.checked } }))}
                    />
                    Available now
                  </label>
                </div>

                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 20, borderTop: "1px solid var(--line)", paddingTop: 16 }}>
                  <button
                    onClick={saveEdit}
                    disabled={detailsPanel.isSaving}
                    style={{
                      flex: 1,
                      padding: "12px",
                      borderRadius: 10,
                      border: "1px solid var(--foreground)",
                      background: "var(--foreground)",
                      color: "var(--background)",
                      fontWeight: 800,
                      cursor: detailsPanel.isSaving ? "not-allowed" : "pointer",
                      opacity: detailsPanel.isSaving ? 0.6 : 1,
                    }}
                  >
                    {detailsPanel.isSaving ? "Saving..." : "Save changes"}
                  </button>
                  <button
                    onClick={closeEditMode}
                    disabled={detailsPanel.isSaving}
                    style={{
                      flex: 1,
                      padding: "12px",
                      borderRadius: 10,
                      border: "1px solid var(--line)",
                      background: "var(--secondary)",
                      color: "var(--foreground)",
                      fontWeight: 800,
                      cursor: detailsPanel.isSaving ? "not-allowed" : "pointer",
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div style={{ borderTop: "1px solid var(--line)", paddingTop: 16 }}>
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>GENRE</div>
                    <div style={{ color: "var(--foreground)", marginTop: 4 }}>{detailsPanel.book.category}</div>
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>AREA</div>
                    <div style={{ color: "var(--foreground)", marginTop: 4 }}>
                      {areaById.get(detailsPanel.book.area_id) ?? "Unknown"}
                    </div>
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>LANGUAGE</div>
                    <div style={{ color: "var(--foreground)", marginTop: 4 }}>{detailsPanel.book.language}</div>
                  </div>

                  {detailsPanel.book.publication_year && (
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>YEAR</div>
                      <div style={{ color: "var(--foreground)", marginTop: 4 }}>{detailsPanel.book.publication_year}</div>
                    </div>
                  )}

                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>STATUS</div>
                    <div
                      style={{
                        color: detailsPanel.book.available_now ? "var(--available)" : "var(--muted)",
                        marginTop: 4,
                        fontWeight: 700,
                      }}
                    >
                      {detailsPanel.book.available_now ? "Available" : "Not available"}
                    </div>
                  </div>

                  {detailsPanel.book.description && (
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>DESCRIPTION</div>
                      <p style={{ color: "var(--foreground)", marginTop: 8, lineHeight: 1.6 }}>
                        {detailsPanel.book.description}
                      </p>
                    </div>
                  )}
                </div>

                <ShareBook book={detailsPanel.book} />

                <div style={{ display: "flex", gap: 10, marginTop: 20, borderTop: "1px solid var(--line)", paddingTop: 16 }}>
                  {isBookOwner ? (
                    <>
                      <button
                        onClick={openEditMode}
                        style={{
                          flex: 1,
                          padding: "12px",
                          borderRadius: 10,
                          border: "1px solid var(--edit)",
                          background: "var(--surface)",
                          color: "var(--edit)",
                          fontWeight: 800,
                          cursor: "pointer",
                        }}
                      >
                        Edit
                      </button>
                      <button
                        onClick={deleteBook}
                        style={{
                          flex: 1,
                          padding: "12px",
                          borderRadius: 10,
                          border: "1px solid var(--danger)",
                          background: "var(--surface)",
                          color: "var(--danger)",
                          fontWeight: 800,
                          cursor: "pointer",
                        }}
                      >
                        Delete
                      </button>
                    </>
                  ) : !detailsPanel.book.available_now ? null : userEmail ? (
                    <button
                      onClick={() => {
                        closeDetails();
                        openRequestPanel(detailsPanel.book!.id, detailsPanel.book!.title, detailsPanel.book!.author);
                      }}
                      style={{
                        flex: 1,
                        padding: "12px",
                        borderRadius: 10,
                        border: "1px solid var(--foreground)",
                        background: "var(--foreground)",
                        color: "var(--background)",
                        fontWeight: 800,
                        cursor: "pointer",
                      }}
                    >
                      Request this book
                    </button>
                  ) : (
                    <a
                      href="/login"
                      style={{
                        flex: 1,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: "12px",
                        borderRadius: 10,
                        border: "1px solid var(--line)",
                        background: "var(--secondary)",
                        color: "var(--foreground)",
                        fontWeight: 800,
                        textDecoration: "none",
                      }}
                    >
                      Login to request
                    </a>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Request Panel (Email modal) */}
      {requestPanel.open ? (
        <div
          onClick={() => setRequestPanel((p) => ({ ...p, open: false }))}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,.45)",
            display: "grid",
            placeItems: "center",
            padding: 16,
            zIndex: 51,
          }}
        >
          <div
            className="min-w-0 max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(560px, 100%)",
              background: "var(--surface)",
              borderRadius: 14,
              border: "1px solid var(--line)",
              padding: 16,
              boxShadow: "0 20px 60px rgba(0,0,0,.25)",
            }}
          >
            <div className="items-start [&>button]:shrink-0" style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <div>
                <div style={{ fontWeight: 900, fontSize: 18, color: "var(--foreground)" }}>Request info</div>
                <div style={{ marginTop: 4, color: "var(--muted)" }}>
                  {requestPanel.title} — {requestPanel.author}
                </div>
              </div>

              <button
                onClick={() => setRequestPanel((p) => ({ ...p, open: false }))}
                style={{
                  border: "1px solid var(--line)",
                  background: "var(--surface)",
                  borderRadius: 10,
                  padding: "8px 10px",
                  cursor: "pointer",
                  color: "var(--foreground)",
                }}
              >
                Close
              </button>
            </div>

            <div style={{ marginTop: 14 }}>
              {requestPanel.loading ? (
                <p style={{ margin: 0, color: "var(--foreground)" }}>Loading giver email…</p>
              ) : requestPanel.error ? (
                <p style={{ margin: 0, color: "var(--danger)" }}>{requestPanel.error}</p>
              ) : requestPanel.giverEmail ? (
                <>
                  <div style={{ fontSize: 13, color: "var(--muted)" }}>Giver email</div>
                  <div style={{ fontWeight: 800, marginTop: 4, color: "var(--foreground)" }}>
                    {requestPanel.giverEmail}
                  </div>

                  <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                    <button
                      onClick={() => copyEmail(requestPanel.giverEmail!)}
                      style={{
                        padding: "10px 12px",
                        borderRadius: 10,
                        border: "1px solid var(--foreground)",
                        background: "var(--surface)",
                        fontWeight: 800,
                        cursor: "pointer",
                        color: "var(--foreground)",
                      }}
                    >
                      Copy email
                    </button>

                    <a
                      href={mailtoHref}
                      style={{
                        padding: "10px 12px",
                        borderRadius: 10,
                        border: "1px solid var(--foreground)",
                        background: "var(--foreground)",
                        color: "var(--background)",
                        fontWeight: 800,
                        textDecoration: "none",
                      }}
                    >
                      Open email app
                    </a>
                  </div>

                  <p style={{ marginTop: 12, color: "var(--muted)", fontSize: 13 }}>
                    If &quot;Open email app&quot; doesn&apos;t work on this device, copy the email and send
                    the request from Gmail/Outlook/webmail.
                  </p>
                </>
              ) : (
                <p style={{ margin: 0, color: "var(--danger)" }}>
                  No giver email returned. (Unexpected)
                </p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
