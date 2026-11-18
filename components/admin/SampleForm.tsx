'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { addDoc, collection, doc, getDocs, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  ImagePlus, X, Star, ChevronLeft, ChevronRight, Plus, Loader2, CheckCircle2, Copy, MessageCircle, ExternalLink, Sparkles, Clapperboard,
} from 'lucide-react';
import { db } from '@/lib/firebase';
import { useAuth } from '@/lib/auth';
import { useSamples } from '@/lib/hooks';
import { useStaffList } from '@/lib/staff';
import { uploadImage } from '@/lib/upload';
import { cldThumb } from '@/lib/format';
import { sampleColors, samplePhotos, sampleLink, shareSampleOnWhatsApp } from '@/lib/samples';
import type { Sample } from '@/lib/types';
import { CATEGORIES, categoryName, normCategory, slugCategory } from '@/lib/categories';
import { useCatalogList, uniqSorted } from '@/lib/catalog-lists';
import PickField from '@/components/admin/PickField';
import AiStudio from './AiStudio';
import Lightbox from '@/components/Lightbox';

interface Photo {
  id: string;
  url?: string; // already uploaded
  file?: File;
  preview: string;
  ai?: boolean; // made by AI → labelled "AI generated"
}
interface ColorRow {
  id: string;
  name: string;
  photo: Photo | null;
}

const uid = () => Math.random().toString(36).slice(2, 10);

/** Design numbers (and photos) already in Job Work / Success ERP — one catalogue for Sales + production. */
interface JwDesign {
  design: string;
  desc?: string;
  work?: string; // ERP catalog / work type
  saleRate?: number; // ERP sale rate (wholesale, per pc)
  mrp?: number;
  ph?: string; // photo from Job Work (data URL or Cloudinary URL)
}
/** Never show ERP cost lines ("FABRIC PCS Rs 2955…") to Sales / customers. */
const safeText = (d: JwDesign | null | undefined) => {
  const t = (d?.work || d?.desc || '').trim();
  return /\bRs\.?\s?\d/i.test(t) ? '' : t;
};
const normNo = (v: string) => String(v || '').toUpperCase().replace(/[\s-]/g, '');
const PREFIX_CAT: Record<string, string> = { SD: 'shudh', RZ: 'rozana', MH: 'maharani', TY: 'tyohaar' };
function useJwDesigns() {
  const [list, setList] = useState<JwDesign[]>([]);
  useEffect(() => {
    getDocs(collection(db, 'jw_designs'))
      .then((sn) => setList(sn.docs.map((d) => d.data() as JwDesign).filter((d) => d && d.design)))
      .catch(() => {}); // not allowed / offline: the form still works
  }, []);
  return list;
}

export default function SampleForm({ initial }: { initial?: Sample }) {
  const router = useRouter();
  const { profile, can } = useAuth();
  const forOthers = !initial && can('addForOthers'); // Sub Admin / Super Admin may add in another Admin's name
  const team = useStaffList(forOthers);
  const [ownerUid, setOwnerUid] = useState(''); // '' = me
  const { samples } = useSamples();
  const jwDesigns = useJwDesigns();
  const editing = !!initial;

  const [photos, setPhotos] = useState<Photo[]>(() =>
    initial ? samplePhotos(initial).map((u) => ({ id: uid(), url: u, preview: cldThumb(u, 400, 500), ai: !!initial.aiImages?.includes(u) })) : [],
  );
  const [videoUrl, setVideoUrl] = useState(initial?.videoUrl || '');
  const [ai, setAi] = useState<{ source: string } | null>(null);
  const [view, setView] = useState<number | null>(null);
  const [aiPrep, setAiPrep] = useState(false);
  const [designNumber, setDesignNumber] = useState(initial?.designNumber || '');
  const [price, setPrice] = useState(initial ? String(initial.price ?? '') : '');
  const [fabric, setFabric] = useState(initial?.fabric || '');
  const [work, setWork] = useState(initial?.work || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [category, setCategory] = useState<string>(normCategory(initial?.category));
  const [colors, setColors] = useState<ColorRow[]>(() =>
    initial && sampleColors(initial).length
      ? sampleColors(initial).map((c) => ({
          id: uid(),
          name: c.name,
          photo: c.photoUrl ? { id: uid(), url: c.photoUrl, preview: cldThumb(c.photoUrl, 120, 120) } : null,
        }))
      : [{ id: uid(), name: '', photo: null }],
  );
  const [quick, setQuick] = useState('');
  const [drag, setDrag] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [saved, setSaved] = useState<Sample | null>(null);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // pick-lists: saved lists + what is already used on designs (+ ERP work types)
  const fabricList = useCatalogList('fabrics');
  const workList = useCatalogList('works');
  const catList = useCatalogList('categories');
  const fabrics = useMemo(() => uniqSorted(fabricList.items, samples.map((s) => s.fabric || '')), [fabricList.items, samples]);
  const works = useMemo(() => uniqSorted(workList.items, samples.map((s) => s.work || ''), jwDesigns.map((d) => d.work || '')), [workList.items, samples, jwDesigns]);
  const catNames = useMemo(
    () => uniqSorted(CATEGORIES.map((c) => c.name), catList.items, samples.map((s) => categoryName(s.category))),
    [catList.items, samples],
  );
  const duplicate = useMemo(
    () =>
      designNumber.trim() &&
      samples.find((s) => !s.isTrashed && s.id !== initial?.id && String(s.designNumber).trim().toLowerCase() === designNumber.trim().toLowerCase()),
    [samples, designNumber, initial?.id],
  );

  const jwMatch = useMemo(() => {
    const n = normNo(designNumber);
    return n ? jwDesigns.find((d) => normNo(d.design) === n) || null : null;
  }, [jwDesigns, designNumber]);
  // Values filled from the ERP for the previous design no — replaced when another design is chosen,
  // but anything the person typed themselves is never overwritten.
  const auto = useRef({ description: '', work: '', price: '', category: '' });
  const onDesignNumber = (v: string) => {
    setDesignNumber(v);
    const n = normNo(v);
    const m = jwDesigns.find((d) => normNo(d.design) === n);
    const A = auto.current;
    const take = (cur: string, prev: string) => !cur.trim() || cur === prev;
    const cat = PREFIX_CAT[n.slice(0, 2)] ? normCategory(PREFIX_CAT[n.slice(0, 2)]) : '';
    if (cat && take(category, A.category)) {
      setCategory(cat);
      A.category = cat;
    }
    const d = ''; // the ERP has no customer description — Work below gets the ERP work type
    // old ERP cost text ("FABRIC PCS Rs 2955…") must never stay in a customer-facing description
    if (take(description, A.description) || /\bRs\.?\s?\d/i.test(description)) {
      setDescription(d);
      A.description = d;
    }
    const w = m?.work || '';
    if (take(work, A.work)) {
      setWork(w);
      A.work = w;
    }
    const r = m && Number(m.saleRate) > 0 ? String(m.saleRate) : '';
    if (take(price, A.price)) {
      setPrice(r);
      A.price = r;
    }
  };
  const applyProductionPhoto = async () => {
    if (!jwMatch?.ph) return;
    try {
      const b = await (await fetch(jwMatch.ph)).blob();
      const f = new File([b], `Design_${normNo(designNumber)}.jpg`, { type: b.type || 'image/jpeg' });
      setPhotos((p) => [...p, { id: uid(), file: f, preview: jwMatch.ph! }]);
      setErrors((e) => ({ ...e, photos: '' }));
    } catch {
      /* ignore */
    }
  };

  // ---------------- photos
  const addFiles = (files: FileList | File[] | null) => {
    if (!files) return;
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    setPhotos((p) => [...p, ...list.map((f) => ({ id: uid(), file: f, preview: URL.createObjectURL(f) }))]);
    setErrors((e) => ({ ...e, photos: '' }));
  };
  const movePhoto = (i: number, d: number) =>
    setPhotos((p) => {
      const j = i + d;
      if (j < 0 || j >= p.length) return p;
      const c = [...p];
      [c[i], c[j]] = [c[j], c[i]];
      return c;
    });
  const makeCover = (i: number) => setPhotos((p) => [p[i], ...p.filter((_, k) => k !== i)]);

  // ---------------- AI model photo / video (works from the first ORIGINAL photo)
  const openAi = async () => {
    const idx = photos.findIndex((p) => !p.ai);
    if (idx < 0) {
      setErrors((e) => ({ ...e, photos: 'Add an original photo of the suit first' }));
      return;
    }
    const p = photos[idx];
    if (p.url) return setAi({ source: p.url });
    setAiPrep(true);
    try {
      const url = await uploadImage(p.file!);
      setPhotos((ps) => ps.map((x) => (x.id === p.id ? { ...x, url, file: undefined } : x)));
      setAi({ source: url });
    } catch (err) {
      setErrors((e) => ({ ...e, photos: (err as Error).message }));
    } finally {
      setAiPrep(false);
    }
  };
  const addAiPhoto = (url: string, asCover: boolean) =>
    setPhotos((ps) => {
      const item = { id: uid(), url, preview: cldThumb(url, 400, 500), ai: true };
      return asCover ? [item, ...ps] : [...ps, item];
    });

  // ---------------- colours
  const addQuickColors = () => {
    const names = quick.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    if (!names.length) return;
    setColors((rows) => {
      const kept = rows.filter((r) => r.name.trim() || r.photo);
      const existing = new Set(kept.map((r) => r.name.trim().toLowerCase()));
      return [...kept, ...names.filter((n) => !existing.has(n.toLowerCase())).map((n) => ({ id: uid(), name: n, photo: null }))];
    });
    setQuick('');
  };

  // ---------------- save
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!photos.length) errs.photos = 'Add at least one sample photo';
    if (!designNumber.trim()) errs.designNumber = 'Required';
    if (!price || Number(price) <= 0) errs.price = 'Enter rate per piece';
    if (!normCategory(category)) errs.category = 'Please select a design category';
    if (!profile) errs.form = 'Please sign in again.';
    const validColors = colors.filter((c) => c.name.trim());
    if (!validColors.length) errs.colors = 'Add at least one colour';
    const names = validColors.map((c) => c.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) errs.colors = 'Two colours have the same name';
    setErrors(errs);
    if (Object.keys(errs).length) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    try {
      const toUpload = photos.filter((p) => !p.url).length + validColors.filter((c) => c.photo && !c.photo.url).length;
      let done = 0;
      const tick = () => setBusy(toUpload ? `Uploading photos ${++done}/${toUpload}…` : 'Saving…');
      setBusy(toUpload ? `Uploading photos 0/${toUpload}…` : 'Saving…');

      const photoUrls = await Promise.all(
        photos.map(async (p) => {
          if (p.url) return p.url;
          const u = await uploadImage(p.file!);
          tick();
          return u;
        }),
      );
      const colorDetails = await Promise.all(
        validColors.map(async (c) => {
          let photoUrl = c.photo?.url || '';
          if (c.photo && !c.photo.url && c.photo.file) {
            photoUrl = await uploadImage(c.photo.file);
            tick();
          }
          return { name: c.name.trim(), photoUrl };
        }),
      );
      setBusy('Saving…');

      const payload = {
        designNumber: designNumber.trim(),
        price: Number(price),
        fabric: fabric.trim(),
        work: work.trim(),
        description: description.trim(),
        category: normCategory(category),
        colors: colorDetails.map((c) => c.name),
        colorDetails,
        imageUrl: photoUrls[0],
        sampleImages: photoUrls,
        aiImages: photoUrls.filter((_, i) => photos[i].ai),
        videoUrl,
        updatedAt: serverTimestamp(),
      };

      const picked = ownerUid ? team.find((t) => t.uid === ownerUid) : null;
      const owner = picked && forOthers ? { uid: picked.uid, name: picked.name } : { uid: profile!.uid, name: profile!.name };
      let id = initial?.id;
      if (editing && id) {
        await updateDoc(doc(db, 'samples', id), payload);
      } else {
        // owner = the logged-in staff member (set automatically, never typed)
        const ref = await addDoc(collection(db, 'samples'), {
          ...payload,
          salesPerson: owner.name, // legacy display field
          createdByUid: owner.uid,
          createdByName: owner.name,
          createdBy: owner.uid === profile!.uid ? profile!.email || '' : '',
          // who actually uploaded it (differs when added on behalf of a busy / unwell Admin)
          addedByUid: profile!.uid,
          addedByName: profile!.name,
          isTrashed: false,
          createdAt: serverTimestamp(),
        });
        id = ref.id;
      }
      setSaved({ ...(initial || { createdByUid: owner.uid, createdByName: owner.name }), ...payload, id: id!, createdAt: null, updatedAt: null } as Sample);
    } catch (err) {
      console.error(err);
      setErrors({ form: (err as Error).message || 'Could not save. Please try again.' });
    } finally {
      setBusy(null);
    }
  };

  const reset = () => {
    setPhotos([]);
    setVideoUrl('');
    setDesignNumber('');
    setPrice('');
    setDescription('');
    setColors([{ id: uid(), name: '', photo: null }]);
    setSaved(null);
    window.scrollTo({ top: 0 });
  };

  return (
    <form onSubmit={save} className="grid gap-6 lg:grid-cols-[1.15fr_1fr]">
      {/* ------------- photos */}
      <section className="card p-5 lg:self-start">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-2xl font-semibold">Sample photos</h2>
          <span className="text-xs text-muted">{photos.length} added · first is cover</span>
        </div>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            addFiles(e.dataTransfer.files);
          }}
          className={`mt-4 grid grid-cols-3 gap-3 rounded-2xl sm:grid-cols-4 ${drag ? 'ring-2 ring-gold-500 ring-offset-4 ring-offset-ivory' : ''}`}
        >
          {photos.map((p, i) => (
            <figure key={p.id}>
            <div className="group relative aspect-[4/5] overflow-hidden rounded-xl bg-sand ring-1 ring-line">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.preview} alt={p.ai ? 'AI generated photo' : 'Original photo'} className="size-full cursor-zoom-in object-cover" onClick={() => setView(i)} />
              {i === 0 && (
                <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-gold-500 px-2 py-0.5 text-[12px] font-semibold text-white">
                  <Star size={10} fill="currentColor" /> Cover
                </span>
              )}
              <button type="button" onClick={() => setPhotos((ps) => ps.filter((x) => x.id !== p.id))} className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-black/55 text-white" aria-label="Remove photo">
                <X size={14} />
              </button>
              <div className="absolute inset-x-1.5 bottom-1.5 flex justify-between">
                <button type="button" onClick={() => movePhoto(i, -1)} disabled={i === 0} className="grid size-7 place-items-center rounded-full bg-white/85 text-ink disabled:opacity-0" aria-label="Move left">
                  <ChevronLeft size={15} />
                </button>
                {i !== 0 && (
                  <button type="button" onClick={() => makeCover(i)} className="rounded-full bg-white/85 px-2 text-[12px] font-medium text-ink">
                    Set cover
                  </button>
                )}
                <button type="button" onClick={() => movePhoto(i, 1)} disabled={i === photos.length - 1} className="grid size-7 place-items-center rounded-full bg-white/85 text-ink disabled:opacity-0" aria-label="Move right">
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
            <figcaption className={`mt-1 text-center text-xs font-medium ${p.ai ? 'text-gold-600' : 'text-muted'}`}>
              {p.ai ? 'AI generated' : 'Original'}
            </figcaption>
            </figure>
          ))}
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex aspect-[4/5] flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-gold-500/50 bg-gold-50/60 text-gold-600 transition hover:border-gold-500 hover:bg-gold-50"
          >
            <ImagePlus size={24} />
            <span className="text-xs font-medium">Add photos</span>
            <span className="hidden text-[12px] text-muted sm:block">or drop here</span>
          </button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        {errors.photos && <p className="mt-2 text-sm text-red-700">{errors.photos}</p>}
        <p className="mt-3 text-xs text-muted">Tip: select several photos at once. Big phone photos are compressed automatically before upload.</p>

        {can('aiMedia') && (
        <div className="mt-4 rounded-2xl border border-gold-500/40 bg-gold-50/60 p-4">
          <p className="flex items-center gap-2 font-medium text-ink"><Sparkles size={16} className="text-gold-600" /> AI model photo &amp; video</p>
          <p className="mt-1 text-xs text-muted">Turn the original suit photo into a photo and a short video of a model wearing it. Marked “AI generated” everywhere.</p>
          <button type="button" className="btn btn-gold mt-3 w-full sm:w-auto" onClick={openAi} disabled={aiPrep || !photos.some((p) => !p.ai)}>
            {aiPrep ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />} Create with AI
          </button>
          {videoUrl && (
            <figure className="mt-3">
              <video src={videoUrl} controls playsInline className="max-h-72 rounded-xl bg-black" />
              <figcaption className="mt-1 flex items-center gap-3 text-xs font-medium text-gold-600">
                <span className="inline-flex items-center gap-1"><Clapperboard size={13} /> AI generated video</span>
                <button type="button" className="text-red-700 underline" onClick={() => setVideoUrl('')}>Remove</button>
              </figcaption>
            </figure>
          )}
        </div>
        )}
      </section>
      {view !== null && photos[view] && (
        <Lightbox
          images={photos.map((p) => p.url || p.preview)}
          index={view}
          onIndexChange={setView}
          onClose={() => setView(null)}
          caption={(i) => (photos[i]?.ai ? 'AI generated' : 'Original')}
        />
      )}
      {ai && (
        <AiStudio
          sourceUrl={ai.source}
          designNumber={designNumber || 'new'}
          aiPhotos={photos.filter((p) => p.ai && p.url).map((p) => p.url!)}
          videoUrl={videoUrl || undefined}
          canSave
          onAddPhoto={addAiPhoto}
          onSaveVideo={(u) => setVideoUrl(u)}
          onClose={() => setAi(null)}
        />
      )}

      {/* ------------- details */}
      <div className="space-y-6">
        <section className="card space-y-4 p-5">
          <h2 className="font-display text-2xl font-semibold">Details</h2>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="field-label">Design no. *</span>
              <input className="input" list="jw-design-list" value={designNumber} onChange={(e) => onDesignNumber(e.target.value)} placeholder="e.g. SD11070" />
              <datalist id="jw-design-list">
                {jwDesigns.slice(0, 3000).map((d) => (
                  <option key={d.design} value={d.design}>{safeText(d)}</option>
                ))}
              </datalist>
              {jwMatch && (
                <span className="mt-1 block text-xs text-leaf-800">
                  In Job Work / ERP{safeText(jwMatch) ? ` · ${safeText(jwMatch)}` : ''}
                  {Number(jwMatch.saleRate) > 0 ? ` · Sale ₹${jwMatch.saleRate}` : ''}{Number(jwMatch.mrp) > 0 ? ` · MRP ₹${jwMatch.mrp}` : ''}
                  {jwMatch.ph && !photos.some((p) => p.preview === jwMatch.ph) && (
                    <button type="button" className="ml-2 underline" onClick={applyProductionPhoto}>
                      Use production photo
                    </button>
                  )}
                </span>
              )}
              {errors.designNumber && <span className="mt-1 block text-xs text-red-700">{errors.designNumber}</span>}
              {duplicate && <span className="mt-1 block text-xs text-amber-700">A design with this number already exists.</span>}
            </label>
            <label className="block">
              <span className="field-label">Rate (₹ / pc) *</span>
              <input className="input" type="number" inputMode="decimal" min={0} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="1995" />
              {errors.price && <span className="mt-1 block text-xs text-red-700">{errors.price}</span>}
              {jwMatch &&
                (Number(jwMatch.saleRate) > 0 || Number(jwMatch.mrp) > 0 ? (
                  <span className="mt-1 flex flex-wrap gap-1.5 text-xs">
                    {Number(jwMatch.saleRate) > 0 && (
                      <button type="button" className="rounded-full bg-leaf-50 px-2 py-0.5 text-leaf-800 ring-1 ring-leaf-100" onClick={() => setPrice(String(jwMatch.saleRate))}>
                        Use sale rate ₹{Number(jwMatch.saleRate).toLocaleString('en-IN')}
                      </button>
                    )}
                    {Number(jwMatch.mrp) > 0 && (
                      <button type="button" className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-900 ring-1 ring-amber-200" onClick={() => setPrice(String(jwMatch.mrp))}>
                        Use MRP ₹{Number(jwMatch.mrp).toLocaleString('en-IN')}
                      </button>
                    )}
                  </span>
                ) : (
                  <span className="mt-1 block text-xs text-amber-800">
                    ERP rate not loaded for this design. Job Work → More → Update from Success ERP → upload ALL_ITEM_MASTER.xlsx, then reopen this page.
                  </span>
                ))}
            </label>
            <div className="block">
              <span className="field-label">Fabric</span>
              <PickField label="Fabric" value={fabric} onChange={setFabric} options={fabrics} onAdd={fabricList.add} placeholder="Choose or add fabric" />
            </div>
            <div className="block">
              <span className="field-label">Work</span>
              <PickField label="Work" value={work} onChange={setWork} options={works} onAdd={workList.add} placeholder="Choose or add work" />
            </div>
          </div>
          <div className="block">
            <span className="field-label">Design category *</span>
            <PickField
              label="Design category"
              value={categoryName(category)}
              onChange={(name) => {
                setCategory(slugCategory(name) ? normCategory(CATEGORIES.find((c) => c.name === name)?.id || slugCategory(name)) : '');
                setErrors((x) => ({ ...x, category: '' }));
              }}
              options={catNames}
              onAdd={(name) => {
                if (!CATEGORIES.some((c) => c.name.toLowerCase() === name.toLowerCase())) catList.add(name);
              }}
              invalid={!!errors.category}
              placeholder="Select category…"
            />
            {errors.category && <span className="mt-1 block text-xs text-red-700">{errors.category}</span>}
          </div>
          <label className="block">
            <span className="field-label">Description (optional)</span>
            <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Dupatta, bottom, any extra details shown to customers" />
          </label>
          {forOthers ? (
            <label className="block">
              <span className="field-label">Sample for (whose name it goes in)</span>
              <select className="input appearance-none" value={ownerUid} onChange={(e) => setOwnerUid(e.target.value)} aria-label="Sample for">
                <option value="">Me ({profile?.name})</option>
                {team.filter((t) => t.uid !== profile?.uid && t.active !== false).map((t) => (
                  <option key={t.uid} value={t.uid}>{t.name}</option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-muted">Use this when an Admin is busy or unwell. The sample is shown as theirs and their share link gets the orders.</span>
            </label>
          ) : (
            <p className="rounded-xl bg-sand/60 px-3.5 py-2.5 text-sm text-muted">
              Added by <span className="font-medium text-ink">{editing ? initial?.createdByName || initial?.salesPerson || '—' : profile?.name}</span>
              {!editing && ' (set automatically)'}
              {editing && initial?.addedByName && initial.addedByUid !== initial.createdByUid && <> · uploaded by {initial.addedByName}</>}
            </p>
          )}
        </section>

        <section className="card p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-2xl font-semibold">Colours</h2>
            <span className="text-xs text-muted">{colors.filter((c) => c.name.trim()).length} colours</span>
          </div>
          <div className="mt-3 flex gap-2">
            <input
              className="input"
              value={quick}
              onChange={(e) => setQuick(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addQuickColors();
                }
              }}
              placeholder="Quick add: Red, Pink, Blue"
            />
            <button type="button" onClick={addQuickColors} className="btn btn-outline shrink-0">Add</button>
          </div>

          <ul className="mt-4 space-y-2.5">
            {colors.map((row) => (
              <li key={row.id} className="flex items-center gap-2.5">
                <input
                  className="input"
                  value={row.name}
                  onChange={(e) => setColors((cs) => cs.map((c) => (c.id === row.id ? { ...c, name: e.target.value } : c)))}
                  placeholder="Colour name (e.g. Rust, M1)"
                />
                <button
                  type="button"
                  onClick={() => setColors((cs) => (cs.length === 1 ? [{ id: uid(), name: '', photo: null }] : cs.filter((c) => c.id !== row.id)))}
                  className="grid size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-red-50 hover:text-red-700"
                  aria-label="Remove colour"
                >
                  <X size={17} />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setColors((cs) => [...cs, { id: uid(), name: '', photo: null }])} className="btn btn-ghost btn-sm mt-3">
            <Plus size={15} /> Add colour row
          </button>
          {errors.colors && <p className="mt-2 text-sm text-red-700">{errors.colors}</p>}
        </section>

        {errors.form && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{errors.form}</p>}

        <div className="sticky bottom-20 z-10 flex gap-3 lg:bottom-4">
          <Link href="/admin/samples" className="btn btn-outline h-12">Cancel</Link>
          <button type="submit" disabled={!!busy} className="btn btn-primary h-12 flex-1">
            {busy ? <Loader2 size={18} className="animate-spin" /> : null}
            {busy || (editing ? 'Save changes' : 'Save & create link')}
          </button>
        </div>
      </div>

      {/* ------------- success */}
      {saved && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 px-4 backdrop-blur-sm">
          <div className="card w-full max-w-sm p-6 text-center animate-fade-up">
            <CheckCircle2 className="mx-auto text-leaf-600" size={48} strokeWidth={1.5} />
            <h3 className="mt-3 font-display text-3xl font-semibold">{editing ? 'Changes saved' : 'Sample created'}</h3>
            <p className="mt-1 text-sm text-muted">Design #{saved.designNumber} is ready — share the link with customers.</p>
            {!editing && saved.createdByUid && saved.createdByUid !== profile?.uid && (
              <p className="mt-2 rounded-lg bg-gold-50 px-3 py-2 text-sm text-gold-600">Added in {saved.createdByName}’s name — orders from this link go to {saved.createdByName}.</p>
            )}
            <div className="mt-4 flex items-center gap-2 rounded-xl bg-sand/70 px-3 py-2 text-left text-xs text-ink">
              <span className="flex-1 truncate">{sampleLink(saved.id, editing ? profile?.uid : saved.createdByUid || profile?.uid)}</span>
            </div>
            <div className="mt-4 grid gap-2.5">
              <button type="button" className="btn btn-whatsapp h-12" onClick={() => shareSampleOnWhatsApp(saved, editing ? profile?.uid : saved.createdByUid || profile?.uid, editing ? profile?.name : saved.createdByName || profile?.name)}>
                <MessageCircle size={18} /> Share on WhatsApp
              </button>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(sampleLink(saved.id, editing ? profile?.uid : saved.createdByUid || profile?.uid));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                >
                  <Copy size={15} /> {copied ? 'Copied!' : 'Copy link'}
                </button>
                <a href={sampleLink(saved.id, editing ? profile?.uid : saved.createdByUid || profile?.uid)} target="_blank" className="btn btn-outline">
                  <ExternalLink size={15} /> Open
                </a>
              </div>
              {editing ? (
                <button type="button" className="btn btn-ghost" onClick={() => router.push('/admin/samples')}>Back to samples</button>
              ) : (
                <button type="button" className="btn btn-ghost" onClick={reset}>Add another sample</button>
              )}
            </div>
          </div>
        </div>
      )}
    </form>
  );
}
