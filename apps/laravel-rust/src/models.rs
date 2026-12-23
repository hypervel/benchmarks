use laravel::model::{BelongsTo, model};
use laravel::time::Timestamp;

#[model]
pub struct Author {
    pub id: i64,
    pub username: String,
    pub created_at: Option<Timestamp>,
    pub updated_at: Option<Timestamp>,
}

#[model]
pub struct Chirp {
    pub id: i64,
    pub text: String,
    pub author_id: i64,
    pub created_at: Option<Timestamp>,
    pub updated_at: Option<Timestamp>,

    #[belongs_to]
    pub author: BelongsTo<Author>,
}
