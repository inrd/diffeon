fn parse(input: &str) -> Vec<u32> {
    let mut out = Vec::new();
    for line in input.lines() {
        for word in line.split_whitespace() {
            if let Ok(n) = word.parse::<u32>() {
                out.push(n);
            }
        }
    }
    out
}

fn total(values: &[u32]) -> u32 {
    values.iter().sum()
}
