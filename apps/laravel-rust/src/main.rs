mod handlers;
mod models;

use std::process::ExitCode;

use laravel::Application;
use laravel::http::middleware::{
    ConvertEmptyStringsToNull, HandleCors, SecurityHeaders, SpoofMethods, TrimStrings, TrustHosts,
};

fn main() -> ExitCode {
    Application::configure()
        .with_middleware(|middleware, _| {
            middleware
                .remove::<SecurityHeaders>()
                .remove::<TrustHosts>()
                .remove::<HandleCors>()
                .remove::<SpoofMethods>()
                .remove::<TrimStrings>()
                .remove::<ConvertEmptyStringsToNull>();
            assert_eq!(middleware.global.names().len(), 0, "global middleware must be empty");
        })
        .with_routing(|routing, _| {
            routing.routes(|route| {
                route.get("/json", handlers::json);
                route.get("/slow", handlers::slow);
                route.get("/api/v1/chirps", handlers::orm_index);
                route.get("/api/v1/chirps/{chirp}", handlers::orm_show);
                route.get("/api/v1/query/chirps", handlers::query_index);
                route.get("/api/v1/query/chirps/{chirp}", handlers::query_show);
            });
        })
        .run()
}
