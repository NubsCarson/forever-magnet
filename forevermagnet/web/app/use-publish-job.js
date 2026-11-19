import { useEffect, useEffectEvent, useState } from "react";
import { request } from "./gateway";

export default function usePublishJob(onReady) {
  const [job, setJob] = useState(null);
  const [stage, setStage] = useState(null);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");
  const ready = useEffectEvent(onReady);

  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    async function poll() {
      try {
        const update = await request(`/api/jobs/${job.id}`, { signal });
        setStage(update);
        switch (update.phase) {
          case "ready":
            ready(await request(`/api/seed/${update.signature}`, { signal }), job, update);
            setJob(null);
            break;
          case "failed":
            setError(update.error);
            setJob(null);
            break;
          case "cancelled":
            setJob(null);
            break;
          default:
            timer = setTimeout(poll, 1250);
        }
      } catch (failure) {
        if (!signal.aborted) {
          setError(failure.message);
          setStage({ phase: "failed" });
          setJob(null);
        }
      }
    }
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [job]);

  function track(nextJob, phase) {
    setPending(null);
    setStage({ phase });
    setJob(nextJob);
  }

  async function decide(decision) {
    if (!job || stage?.phase !== "review" || pending) return;
    setError("");
    setPending(decision);
    try {
      const headers = { "Content-Type": "application/json" };
      if (job.token) headers.Authorization = `Bearer ${job.token}`;
      await request(`/api/jobs/${job.id}/decision`, { method: "POST", headers, body: JSON.stringify(decision) });
    } catch (failure) {
      setError(failure.message);
      setPending(null);
    }
  }

  return { job, stage, setStage, error, setError, track, pending, decide };
}
