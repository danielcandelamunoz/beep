//! What the node knows of the agents it can start: which ones, how their
//! adapters stand, the user's settings for them, and how sessions reach the
//! Beep MCP server and skills.

use super::{
    harnesses::{self, Latest, Settings},
    kinds::{AgentKind, Detection},
    mcp_launch::Launch,
    models::{self, ModelCache},
};
use crate::{
    process::{
        self,
        spawn_env::{self, Scope},
    },
    status::{Agent, AgentState},
};
use anyhow::Result;
use beep_proto::node::AdapterInstall;
use beep_proto::node::agent::{self, ModelList, SESSIONS_PROTOCOL};
use beep_proto::node::harness::{AgentSettings, HarnessReport};
use beep_proto::watched;
use beep_proto::{AccountName, AgentHost};
use std::{
    collections::BTreeMap,
    env,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Notify, watch},
    time::timeout,
};

/// How long resumed sessions wait for the user's agent settings before
/// starting without them.
pub(super) const SETTINGS_WAIT: Duration = Duration::from_secs(60);

/// How the adapters the node installs stand, by agent name, and Try again.
#[derive(Default)]
pub(crate) struct Installs {
    pub(in crate::agents) states: watch::Sender<BTreeMap<&'static str, Install>>,
    /// Wakes the worker for a detection now rather than in an hour.
    pub(in crate::agents) again: Notify,
}

#[derive(Clone, PartialEq)]
pub(crate) enum Install {
    Running,
    Done,
    Failed(String),
}

impl Installs {
    pub(in crate::agents) fn set(&self, name: &'static str, install: Install) {
        self.states.send_modify(|states| {
            states.insert(name, install);
        });
    }

    /// Takes what a detection found: an agent on the node's own adapter is
    /// done, one still lacking keeps how its last try went, and the others
    /// are forgotten.
    pub(in crate::agents) fn saw(&self, detection: &Detection) {
        self.states.send_if_modified(|installs| {
            let before = installs.clone();
            installs.retain(|name, _| detection.lacking.iter().any(|known| known.name == *name));

            for name in &detection.on_own_node {
                installs.insert(name, Install::Done);
            }
            *installs != before
        });
    }

    /// The adapters on their way or failed, for the machine's report.
    pub(in crate::agents) fn pending(&self) -> Vec<AdapterInstall> {
        watched::read_sent(&self.states, |states| {
            states
                .iter()
                .filter_map(|(name, install)| {
                    let failed = match install {
                        Install::Running => None,
                        Install::Failed(reason) => Some(reason.clone()),
                        Install::Done => return None,
                    };
                    Some(AdapterInstall {
                        agent: (*name).to_owned(),
                        failed,
                    })
                })
                .collect()
        })
    }

    /// `kinds`, then the agents whose adapter is on its way or failed.
    pub(in crate::agents) fn report(&self, kinds: &[AgentKind]) -> Vec<Agent> {
        let installs = watched::read_sent(&self.states, Clone::clone);
        let mut agents: Vec<Agent> = kinds
            .iter()
            .map(|kind| Agent {
                name: kind.name.clone(),
                state: match installs.get(kind.name.as_str()) {
                    Some(Install::Done) => AgentState::OwnAdapter,
                    _ => AgentState::Ready,
                },
            })
            .collect();
        for (name, install) in installs.iter() {
            if kinds.iter().any(|kind| kind.name == *name) {
                continue;
            }

            let state = match install {
                Install::Running => AgentState::Installing,
                Install::Failed(reason) => AgentState::Failed {
                    reason: reason.clone(),
                },
                Install::Done => continue,
            };
            agents.push(Agent {
                name: (*name).to_owned(),
                state,
            });
        }

        agents
    }
}

#[derive(Default)]
pub struct Catalog {
    /// The agents it can start, replaced when detection finds others.
    pub(super) kinds: watch::Sender<Arc<Vec<AgentKind>>>,
    /// The adapters the node installs itself.
    pub(super) adapters: Installs,
    /// The models each agent offers, found lately.
    pub(super) models: ModelCache,
    /// The user's settings for each agent, applied when one starts.
    pub(super) settings: Settings,
    /// Saved Beep instructions, supplied to sessions without editing agent files.
    pub(super) instructions: Mutex<Option<String>>,
    /// The newest versions of the agents, found lately.
    pub(super) latest: Latest,
    /// Set once the mesh gave the user's agent settings, which resumed
    /// sessions start with.
    pub(super) settled: watch::Sender<bool>,
    /// How sessions start the Beep MCP server: `None` for a node that does
    /// not serve it, as in tests.
    pub(super) mcp: Option<Arc<Launch>>,
    /// Beep's own skills folder, listed for sessions: `None` lists none.
    pub(super) skills_dir: Option<PathBuf>,
}

impl Catalog {
    pub(crate) fn new(
        kinds: Vec<AgentKind>,
        mcp: Option<Arc<Launch>>,
        skills_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            kinds: watch::Sender::new(Arc::new(kinds)),
            mcp,
            skills_dir,
            ..Self::default()
        }
    }

    /// The CLI of agent `name`, with `args`, as a plan read starts it: signed
    /// in as the agent's sessions on `account` are, with the user's settings
    /// for it. `None` when this node does not run it or the user turned it off.
    pub(super) fn cli(
        &self,
        name: &str,
        account: Option<&AccountName>,
        args: &[&str],
    ) -> Option<tokio::process::Command> {
        let kind = watched::read_sent(&self.kinds, |kinds| {
            kinds.iter().find(|kind| kind.name == name).cloned()
        })?;
        let kind = self.settings.configured(&kind).ok()?;
        let program = harnesses::find(name)?;
        let mut command = process::command(program);
        spawn_env::apply(&mut command, Scope::for_agent(name, account));
        command
            .args(args)
            .envs(&kind.env)
            .current_dir(env::temp_dir());
        Some(command)
    }

    /// What this node finds of each agent harness it knows.
    pub(super) async fn harnesses(&self, refresh: bool) -> HarnessReport {
        let kinds = watched::read_sent(&self.kinds, Clone::clone);

        harnesses::report(&kinds, &self.settings, &self.latest, refresh).await
    }

    /// Applies the saved Beep instructions to sessions started or resumed from now on.
    pub(crate) fn set_instructions(&self, text: Option<String>) {
        *crate::lock(&self.instructions) = text;
    }

    /// Takes the user's settings for the agents in place of the ones
    /// before; sessions start with them from now on.
    pub(crate) fn set_settings(&self, settings: AgentSettings) {
        self.settings.set(settings);
    }

    /// The mesh gave the user's settings: sessions held over a restart
    /// may start.
    pub(crate) fn settings_arrived(&self) {
        self.settled.send_replace(true);
    }

    /// Takes the agents a new detection found, when they differ.
    pub(super) fn set_kinds(&self, kinds: Vec<AgentKind>) {
        let changed = self.kinds.send_if_modified(|current| {
            if **current == kinds {
                return false;
            }
            *current = Arc::new(kinds);
            true
        });

        if changed {
            let names: Vec<String> = watched::read_sent(&self.kinds, |kinds| {
                kinds.iter().map(|kind| kind.name.clone()).collect()
            });
            log::info!("coding agents now: {}", names.join(", "));
        }
    }

    /// Readies what `kind` reads before it starts: for flsh, the user's
    /// flsh settings in its config.
    pub(super) async fn prepare(&self, kind: &AgentKind) -> Result<()> {
        let configured = self.settings.configured(kind)?;
        self.settings.prepare(&configured).await
    }

    /// Waits for the user's agent settings for `SETTINGS_WAIT` at most;
    /// whether they came.
    pub(super) async fn settings_came(&self) -> bool {
        let mut settled = self.settled.subscribe();

        timeout(
            SETTINGS_WAIT,
            watched::wait_for(&mut settled, |settled| *settled),
        )
        .await
        .is_ok()
    }

    /// The settings now in force.
    pub fn settings(&self) -> AgentSettings {
        self.settings.current()
    }

    /// The models the agent `name` can run on here; `None` when this node
    /// has no such agent.
    pub(crate) async fn models(&self, name: &str) -> Option<ModelList> {
        let kind = self.named(name)?;
        let kind = self
            .settings
            .configured(&kind)
            .unwrap_or_else(|_| kind.clone());
        let default_model = kind.default_model.clone();
        let mut list = self.models.get(name, models::find(kind)).await;
        if let Some(model) = default_model {
            list.current = Some(model.to_string());
        }
        Some(list)
    }

    /// The protocols to offer: one per agent, and `agents/1` always, so the
    /// sessions found on disk list even when no agent's program was found.
    pub fn offers(&self) -> Vec<String> {
        let mut offers: Vec<String> = self
            .kinds()
            .iter()
            .map(|kind| agent::protocol(&kind.name))
            .collect();
        offers.push(SESSIONS_PROTOCOL.to_owned());
        offers.push(agent::SESSION_FOLLOW_PROTOCOL.to_owned());
        offers.push(beep_proto::node::events::PROTOCOL.to_owned());
        offers
    }

    /// The agent called `name`, when this node has it.
    pub(crate) fn named(&self, name: &str) -> Option<AgentKind> {
        self.kinds().iter().find(|kind| kind.name == name).cloned()
    }

    /// The agent called `name`, or why this node cannot start it.
    pub(super) fn kind_or_refusal(&self, name: &str) -> Result<AgentKind, String> {
        let kinds = self.kinds();

        kinds
            .iter()
            .find(|kind| kind.name == name)
            .cloned()
            .ok_or_else(|| {
                let have: Vec<&str> = kinds.iter().map(|kind| kind.name.as_str()).collect();
                format!(
                    "This machine has no {name} agent. It has: {}.",
                    have.join(", ")
                )
            })
    }

    /// The agents this node can start now.
    pub(crate) fn kinds(&self) -> Arc<Vec<AgentKind>> {
        watched::read_sent(&self.kinds, Clone::clone)
    }

    /// Changes each time the agents this node can start change.
    pub(crate) fn kinds_changed(&self) -> watch::Receiver<Arc<Vec<AgentKind>>> {
        self.kinds.subscribe()
    }

    /// The harness Auto starts here, as a desktop picks one when the start
    /// names none.
    pub(crate) fn auto_harness(&self) -> Option<AgentKind> {
        let kinds = self.kinds();
        let host = AgentHost {
            machine_id: String::new(),
            machine_name: String::new(),
            agents: kinds.iter().map(|kind| kind.name.clone()).collect(),
            workspace: None,
            home: None,
            capabilities: Vec::new(),
        };
        let name = beep_mesh::machine::pick_agent(&host, None).ok()?;

        kinds.iter().find(|kind| kind.name == name).cloned()
    }
}

#[cfg(test)]
#[path = "../tests/agents_catalog.rs"]
mod tests;
