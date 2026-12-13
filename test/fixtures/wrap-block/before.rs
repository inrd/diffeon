fn parse(input: &str) -> Vec<u32> {
    let mut out = Vec::new();
    for word in input.split_whitespace() {
        let n: u32 = word.parse().unwrap();
        out.push(n);
    }
    out
}

fn total(values: &[u32]) -> u32 {
    values.iter().sum()
}
