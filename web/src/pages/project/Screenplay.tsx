import { useEffect, useState } from 'react';
import { ErrorNote } from '../../components/ui';
import { api } from '../../lib/api';
import { useAction } from '../../lib/hooks';
import type { TabProps } from './ProjectPage';

const LOCKED_FROM = ['screenplay_locked', 'bible_locked', 'shotlist_locked', 'storyboard_approved', 'budget_requested', 'budget_approved', 'in_generation', 'dailies_review', 'rough_cut', 'picture_lock', 'final_qa', 'released', 'cancelled'];

export default function Screenplay({ project: p, reload }: TabProps) {
  const [text, setText] = useState(p.screenplay);
  const [baseRev, setBaseRev] = useState(p.screenplayRev);
  const { busy, error, run } = useAction();
  const locked = LOCKED_FROM.includes(p.state) || (p.state === 'on_hold' && LOCKED_FROM.includes(p.heldFrom ?? ''));
  const dirty = text !== p.screenplay;

  useEffect(() => {
    // Adopt server text when someone else saved and there are no local edits.
    if (p.screenplayRev !== baseRev && !dirty) {
      setText(p.screenplay);
      setBaseRev(p.screenplayRev);
    }
  }, [p.screenplay, p.screenplayRev, baseRev, dirty]);

  const missingTags = p.bundle.scenes.filter((s) => (s.status ?? 'active') === 'active' && !text.includes(`[${s.id}]`)).map((s) => s.id);
  const pages = Math.max(1, Math.round(text.split('\n').length / 55));

  const save = async () => {
    const res = await run(() => api.put(`/api/projects/${p.id}/screenplay`, { text, rev: baseRev }));
    if (res) {
      await reload();
      setBaseRev(baseRev + 1);
    }
  };

  return (
    <>
      <div className="spread" style={{ marginBottom: 16 }}>
        <p className="muted">
          Write in standard screenplay format. Tag every scene heading with its scene ID, for example <code>INT. LAMP ROOM - NIGHT [SC010]</code>, so the shot plan can follow the script. About {pages} page{pages === 1 ? '' : 's'}.
        </p>
        <div className="row">
          {dirty && <span className="faint">Unsaved changes</span>}
          {!locked && (
            <button className="primary" onClick={() => void save()} disabled={busy || !dirty}>
              Save screenplay
            </button>
          )}
        </div>
      </div>
      {locked && <div className="note warn" style={{ marginBottom: 16 }}>The screenplay is locked at gate P4. Reopen the screenplay stage from the Overview to revise it.</div>}
      {missingTags.length > 0 && !locked && (
        <div className="note warn" style={{ marginBottom: 16 }}>
          Scene headings not yet tagged in the script: {missingTags.join(', ')}. Gate P4 needs every scene tagged.
        </div>
      )}
      <ErrorNote error={error} />
      <textarea
        className="screenplay"
        aria-label="Screenplay"
        value={text}
        readOnly={locked}
        onChange={(e) => setText(e.target.value)}
        spellCheck
        placeholder={'FADE IN:\n\nINT. LIGHTHOUSE LAMP ROOM - NIGHT [SC010]\n\nWind hammers the glass. MARA (40s) climbs the last steps…'}
      />
    </>
  );
}
