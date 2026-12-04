//! Play the built-in meeting in the terminal.
//!
//! ```text
//! cargo run -p mindpulse-core --example demo            # real time
//! cargo run -p mindpulse-core --example demo -- --fast  # no waiting
//! cargo run -p mindpulse-core --example demo -- --json  # one JSON frame per line
//! ```

use mindpulse_core::stt::{Pace, SimulatedMeeting};
use mindpulse_core::{EngineConfig, GraphEvent, Session};

fn describe(event: &GraphEvent) -> String {
    match event {
        GraphEvent::NodeSpawn { node } => format!("+ node   #{} {}", node.id, node.label),
        GraphEvent::NodeUpdate {
            id,
            weight,
            mentions,
            kind,
            ..
        } => format!("  update #{id} weight {weight:.2}, {mentions} mentions, {kind:?}"),
        GraphEvent::EdgeLink { edge } => format!(
            "  edge   #{} -> #{} {:?} ({:.0})",
            edge.from, edge.to, edge.kind, edge.weight
        ),
        GraphEvent::ClusterForm {
            cluster,
            label,
            members,
        } => {
            format!("  cluster {cluster} \"{label}\" {members:?}")
        }
        GraphEvent::NodeSplit { parent, children } => {
            let labels: Vec<&str> = children.iter().map(|c| c.label.as_str()).collect();
            format!("* split  #{parent} -> {labels:?}")
        }
        GraphEvent::NodeMerge { a, b } => format!("* merge  #{b} into #{a}"),
        GraphEvent::Decay { nodes, .. } => format!("  decay  {} nodes", nodes.len()),
        GraphEvent::Prune { id } => format!("- prune  #{id}"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let fast = args.iter().any(|a| a == "--fast");
    let json = args.iter().any(|a| a == "--json");
    let pace = if fast { Pace::Instant } else { Pace::Realtime(1.0) };

    let source = SimulatedMeeting::default().with_pace(pace);
    let (session, frames) = Session::spawn(Box::new(source), EngineConfig::default());

    let mut counts = std::collections::BTreeMap::<&str, usize>::new();
    for frame in frames {
        if json {
            println!("{}", serde_json::to_string(&frame).expect("frame serialises"));
            continue;
        }
        // A frame without a chunk carries decay from a silent stretch.
        match &frame.chunk {
            Some(c) => println!(
                "[{:02}:{:02}.{:03}] {}: {}",
                c.t_ms / 60_000,
                c.t_ms / 1000 % 60,
                c.t_ms % 1000,
                c.speaker,
                c.text
            ),
            None => println!("(silence)"),
        }
        for event in &frame.events {
            let name = match event {
                GraphEvent::NodeSpawn { .. } => "NodeSpawn",
                GraphEvent::NodeUpdate { .. } => "NodeUpdate",
                GraphEvent::EdgeLink { .. } => "EdgeLink",
                GraphEvent::ClusterForm { .. } => "ClusterForm",
                GraphEvent::NodeSplit { .. } => "NodeSplit",
                GraphEvent::NodeMerge { .. } => "NodeMerge",
                GraphEvent::Decay { .. } => "Decay",
                GraphEvent::Prune { .. } => "Prune",
            };
            *counts.entry(name).or_default() += 1;
            println!("    {}", describe(event));
        }
    }

    if !json {
        let snapshot = session.snapshot();
        println!();
        println!(
            "final graph: {} nodes, {} edges, {} clusters",
            snapshot.nodes.len(),
            snapshot.edges.len(),
            snapshot.clusters.len()
        );
        let sizes: Vec<usize> = snapshot.clusters.iter().map(|c| c.members.len()).collect();
        println!("cluster sizes: {sizes:?}");
        println!("events: {counts:?}");
        let mut nodes = snapshot.nodes;
        nodes.sort_by(|a, b| b.weight.total_cmp(&a.weight));
        for node in nodes.iter().take(12) {
            println!(
                "  {:<14} {:?}, weight {:.2}, {} mentions",
                node.label, node.kind, node.weight, node.mentions
            );
        }
    }
    session.stop().expect("simulated source never fails");
}
