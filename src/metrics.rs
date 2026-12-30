use std::fmt;

use prometheus_client::encoding::{EncodeLabelSet, text::encode};
use prometheus_client::metrics::{
    counter::Counter,
    family::Family,
    gauge::Gauge,
    histogram::{Histogram, exponential_buckets},
};
use prometheus_client::registry::Registry;

#[derive(Clone, Debug, EncodeLabelSet, Eq, Hash, PartialEq)]
struct SessionEnd {
    reason: &'static str,
}

pub(crate) struct Metrics {
    registry: Registry,
    in_use: Gauge,
    active: Gauge,
    queued: Gauge,
    pub queue_wait: Histogram,
    pub startup: Histogram,
    pub startup_failures: Counter,
    ends: Family<SessionEnd, Counter>,
}

impl Metrics {
    pub(crate) fn new() -> Self {
        let mut registry = Registry::with_prefix("pandagang");
        let in_use = Gauge::default();
        let active = Gauge::default();
        let queued = Gauge::default();
        let queue_wait = Histogram::new(exponential_buckets(0.001, 2.0, 17));
        let startup = Histogram::new(exponential_buckets(0.001, 2.0, 17));
        let startup_failures = Counter::default();
        let ends = Family::<SessionEnd, Counter>::default();
        registry.register(
            "sessions_in_use",
            "Session slots held through process cleanup",
            in_use.clone(),
        );
        registry.register(
            "sessions_active",
            "Active client WebSockets and HTTP fetch jobs",
            active.clone(),
        );
        registry.register(
            "sessions_queued",
            "Requests waiting in the session queue",
            queued.clone(),
        );
        registry.register(
            "queue_wait_seconds",
            "Completed waits in the session queue",
            queue_wait.clone(),
        );
        registry.register(
            "startup_seconds",
            "Time to a successful Lightpanda handshake",
            startup.clone(),
        );
        registry.register(
            "startup_failures",
            "Failed or timed-out engine starts",
            startup_failures.clone(),
        );
        registry.register(
            "session_ends",
            "Closed active sessions by reason",
            ends.clone(),
        );
        Self {
            registry,
            in_use,
            active,
            queued,
            queue_wait,
            startup,
            startup_failures,
            ends,
        }
    }

    pub(crate) fn scrape(&self, in_use: usize, queued: usize) -> Result<String, fmt::Error> {
        self.in_use.set(in_use as i64);
        self.queued.set(queued as i64);
        let mut output = String::new();
        encode(&mut output, &self.registry)?;
        Ok(output)
    }

    pub(crate) fn active_session(&self) -> ActiveSession<'_> {
        self.active.inc();
        ActiveSession(&self.active)
    }

    pub(crate) fn session_ended(&self, reason: &'static str) {
        self.ends.get_or_create(&SessionEnd { reason }).inc();
    }
}

pub(crate) struct ActiveSession<'a>(&'a Gauge);

impl Drop for ActiveSession<'_> {
    fn drop(&mut self) {
        self.0.dec();
    }
}
