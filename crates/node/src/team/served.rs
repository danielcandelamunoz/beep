//! What a device serves as its mesh's gateway. The gateway loop is the only
//! writer; the asks, the apps and the board streams follow it.

use super::{board::Boards, cards::Teammates};
use beep_proto::team::TeamRepo;
use iroh::EndpointId;
use std::collections::BTreeMap;

/// What this device serves as its mesh's gateway, as the gateway loop
/// publishes it (`TeamLink::publish`): nobody else changes it.
#[derive(Default)]
pub(crate) struct Served {
    /// The machine of this mesh that acts for each team, as this device
    /// elected it.
    pub(crate) gateways: BTreeMap<TeamRepo, EndpointId>,
    /// The boards this device serves as its mesh's gateway.
    pub(crate) boards: Boards,
    /// The teammates' cards this device follows as its mesh's gateway.
    pub(crate) teammates: BTreeMap<TeamRepo, Teammates>,
}
