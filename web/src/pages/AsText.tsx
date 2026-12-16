import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useApp } from "../ctx";
import { Crumbs, Loading } from "../ui";

export function AsText() {
  const { session } = useApp();
  const [me, setMe] = useState(false);
  const data = useQuery(api.web.lookText, { session, me });
  return (
    <main>
      <Crumbs items={[{ to: "/", label: "Now" }, { label: "As text" }]} />
      <div className="sec-head">
        <h1>Agent text</h1>
        <span className="sub">exactly what <span className="mono">lattice look</span> prints for you, from the same data</span>
        <div className="right">
          <div className="seg" role="group" aria-label="Scope">
            <button aria-current={!me ? "true" : undefined} onClick={() => setMe(false)}>Everyone</button>
            <button aria-current={me ? "true" : undefined} onClick={() => setMe(true)}>Mine</button>
          </div>
        </div>
      </div>
      {!data || !data.ok ? <Loading /> : <pre className="textview scroll" style={{ margin: 0 }}>{data.text}</pre>}
    </main>
  );
}
